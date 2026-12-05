import {
  err,
  ok,
  type Fetcher,
  type Logger,
  type ProjectRepository,
  type ProviderError,
  type Result,
  type ToolDefinition,
} from '@edgar/core';
import { z } from 'zod';
import { parsedRest, type RestRequest } from '../client/rest';
import { credentialOf, type GithubVariables } from '../client/token';
import { repositoryPattern } from '../feeder/poll';
import {
  freshMemory,
  keep,
  placeIn,
  recall,
  searchesPerMinute,
  type SearchMemory,
} from './throttle';

/** What the code search reads of its mount: the repositories it feeds from, the workspace's project repositories, the token and the fetcher. */
export interface SearchContext {
  readonly mountId: string;
  readonly options: { readonly repos?: readonly string[] | undefined };
  readonly environment: GithubVariables;
  readonly fetch: Fetcher;
  readonly log?: Logger;
  readonly projects: readonly ProjectRepository[];
}

/** One file the search found: its repository, its path, and the projects that work on the repository, empty when none does. */
interface Hit {
  readonly repository: string;
  readonly path: string;
  readonly projects: readonly string[];
}

/** What a search answers: the files found, or why it found nothing, so a session reads it and goes on. */
type SearchAnswer =
  | {
      readonly status: 'found';
      readonly total: number;
      readonly hits: readonly Hit[];
      readonly note?: string;
    }
  | { readonly status: 'rate_limited'; readonly retryInSeconds: number; readonly message: string }
  | { readonly status: 'unavailable' | 'invalid'; readonly message: string };

/** The most files one search answers with. */
const hitLimit = 10;

/** What an answer with no hits says, so a session never reads it as the code being absent. */
const emptyNote =
  'No hits is not proof the code is absent: the search covers only default branches, and GitHub indexes new code with a delay. Read the code another way before you rely on it.';

/** The operation of a code search, as the mapping table and the quota meter name it. */
const operation = 'search.code';

const Input = z.strictObject({
  query: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .describe(
      'Text, a symbol or a file name to find, such as "store stats failed"; GitHub qualifiers path:, filename:, extension: and language: may follow. Never repo:, org: or user:: the search covers the workspace repositories only.',
    ),
});

const Found = z.object({
  total_count: z.int().min(0),
  items: z
    .array(
      z.object({
        path: z.string().min(1).max(1000),
        repository: z.object({ full_name: z.string().min(1).max(140) }),
      }),
    )
    .max(100),
});

/** A qualifier that would take the search beyond the workspace's repositories. */
const scopeQualifier = /(?:^|[\s(])-?(?:repo|org|user):/i;

/**
 * Lists the repositories a mount's search covers, by their lower-case name: those it feeds from and those the workspace's projects work on through it or name no forge for, each with its projects.
 * @param context The mount's repositories and the workspace's project repositories.
 * @returns The repositories, each with its name as written and its projects.
 */
export function scopeOf(
  context: Pick<SearchContext, 'mountId' | 'options' | 'projects'>,
): ReadonlyMap<string, { readonly repository: string; readonly projects: readonly string[] }> {
  const scope = new Map<string, { readonly repository: string; readonly projects: string[] }>();
  const add = (repository: string, project: string | undefined) => {
    if (!repositoryPattern.test(repository)) return;
    const known = scope.get(repository.toLowerCase()) ?? { repository, projects: [] };
    if (project !== undefined && !known.projects.includes(project)) known.projects.push(project);
    scope.set(repository.toLowerCase(), known);
  };
  for (const repository of context.options.repos ?? []) add(repository, undefined);
  for (const entry of context.projects)
    if (entry.forge === undefined || entry.forge === context.mountId)
      add(entry.repository, entry.project);
  return scope;
}

/**
 * Shapes GitHub's search query: the text, then one `repo:` qualifier per repository of the scope.
 * @param text The text to find.
 * @param repositories The repositories, as owner/name.
 * @returns The query.
 */
export function searchQuery(text: string, repositories: readonly string[]): string {
  return [text, ...repositories.map((repository) => `repo:${repository}`)].join(' ');
}

/**
 * Turns a failed search into what the session reads: a rate limit with when to try again, a token GitHub refuses for code search, or a query GitHub refused; any other failure stays a failure.
 * @param memory The mount's memory, which keeps when GitHub said to wait.
 * @param failure The failure.
 * @param now The time now, in milliseconds.
 * @returns The answer, or the failure.
 */
function answerOf(
  memory: SearchMemory<SearchAnswer>,
  failure: ProviderError,
  now: number,
): Result<SearchAnswer, ProviderError> {
  switch (failure.code) {
    case 'error_github_rate_limited': {
      memory.until = failure.retryAt?.getTime() ?? now + 60_000;
      return ok(limited(Math.max(1, Math.ceil((memory.until - now) / 1000))));
    }
    case 'error_github_unauthenticated':
    case 'error_github_denied':
      return ok({
        status: 'unavailable',
        message:
          "Code search is unavailable: GitHub refused this mount's token for it. Read the code another way.",
      });
    case 'error_github_invalid':
      return ok({ status: 'invalid', message: `GitHub refused the query. ${failure.message}` });
    default:
      return err(failure);
  }
}

/**
 * Says the search must wait.
 * @param seconds The whole seconds to wait.
 * @returns The answer.
 */
function limited(seconds: number): SearchAnswer {
  return {
    status: 'rate_limited',
    retryInSeconds: seconds,
    message: `Rate limited: GitHub allows ${searchesPerMinute} code searches a minute. Try again in ${seconds} s.`,
  };
}

/**
 * Searches the scope's code on GitHub, once the window has room, and keeps an answer with hits for its query; an answer with none is never kept, since the index may lag behind a push. The total leaves out hits outside the workspace.
 * @param context The mount.
 * @param memory The mount's memory.
 * @param query The text, and the scope.
 * @param signal Cancels the call.
 * @param now The clock, in milliseconds.
 * @returns The answer, or a failure no answer covers.
 */
async function searched(
  context: SearchContext,
  memory: SearchMemory<SearchAnswer>,
  query: { readonly text: string; readonly scope: ReturnType<typeof scopeOf> },
  signal: AbortSignal,
  now: () => number,
): Promise<Result<SearchAnswer, ProviderError>> {
  const wait = placeIn(memory, now());
  if (wait > 0) return ok(limited(wait));
  const repositories = [...query.scope.values()].map((entry) => entry.repository);
  const q = encodeURIComponent(searchQuery(query.text, repositories));
  const path = `/search/code?q=${q}&per_page=${hitLimit}`;
  const token = credentialOf(context);
  const request: RestRequest = {
    fetch: context.fetch,
    token,
    method: 'GET',
    path,
    operation,
    target: undefined,
  };
  const found = await parsedRest(request, Found, signal);
  if (!found.ok) return answerOf(memory, found.error, now());
  const hits = found.value.items.flatMap(({ path: file, repository }) => {
    const known = query.scope.get(repository.full_name.toLowerCase());
    return known === undefined
      ? []
      : [{ repository: repository.full_name, path: file, projects: known.projects }];
  });
  const dropped = found.value.items.length - hits.length;
  const total = Math.max(found.value.total_count - dropped, hits.length);
  if (hits.length === 0) return ok({ status: 'found', total, hits: [], note: emptyNote });
  const answer: SearchAnswer = { status: 'found', total, hits: hits.slice(0, hitLimit) };
  keep(memory, query.text, answer, now());
  return ok(answer);
}

/**
 * Builds the read-only tool that searches the code of the workspace's repositories on their default branches, throttled to GitHub's code search limit, with each answer that has hits kept for ten minutes.
 * @param now The clock, in milliseconds.
 * @returns The tool.
 */
export function searchCode(now: () => number = Date.now): ToolDefinition<SearchContext> {
  const memories = new WeakMap<SearchContext, SearchMemory<SearchAnswer>>();
  return {
    name: 'search_code',
    description: `Searches the code of this workspace's repositories on their default branches for text, a symbol or a file name, and answers at most ${hitLimit} files, each with its repository, its path and the projects that work on it. GitHub allows ${searchesPerMinute} searches a minute.`,
    reads: true,
    input: Input,
    run: async (input, context, call) => {
      const parsed = Input.safeParse(input);
      const text = parsed.success ? parsed.data.query : '';
      if (text === '' || scopeQualifier.test(text))
        return ok({
          status: 'invalid',
          message: 'Search with text alone; repo:, org: and user: are not allowed.',
        });
      const scope = scopeOf(context);
      if (scope.size === 0)
        return ok({
          status: 'unavailable',
          message: 'This workspace names no GitHub repository to search.',
        });
      const memory = memories.get(context) ?? freshMemory<SearchAnswer>();
      memories.set(context, memory);
      const kept = recall(memory, text, now());
      if (kept !== undefined) return ok(kept);
      return searched(context, memory, { text, scope }, call.signal, now);
    },
  };
}
