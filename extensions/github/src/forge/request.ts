import {
  err,
  ok,
  problem,
  type Fetcher,
  type Logger,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer, notSent, type Call } from '../client/mapping';
import { graphql, rest, type RestRequest } from '../client/rest';
import { credentialOf, type GithubVariables } from '../client/token';
import { errors } from '../error';
import { repositoryPattern } from '../feeder/poll';

/** What the GitHub forge is built from: the token, the host's fetcher and, when the host gives one, its log. */
export interface GithubForgeContext {
  readonly environment: GithubVariables;
  readonly fetch: Fetcher;
  readonly log?: Logger;
}

/** A commit id: 40 lowercase hex digits. */
const shaPattern = /^[0-9a-f]{40}$/;

/** A commit, tree or blob id in an answer; any other value makes the answer a bad one. */
export const Sha = z.string().regex(shaPattern);

/** The kinds of name the forge checks before it sends anything. */
type NameKind =
  | 'repository'
  | 'branch'
  | 'commit'
  | 'commit id'
  | 'check run'
  | 'pull request'
  | 'review note';

const namePatterns = {
  repository: repositoryPattern,
  branch:
    /^(?!.*\.\.)(?!.*\.lock(?:\/|$))(?=.{1,255}$)[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*(?<!\.)$/,
  commit: shaPattern,
  'commit id': /^[0-9a-f]{7,40}$/,
  'check run': /^[1-9][0-9]{0,15}$/,
  'pull request': /^[1-9][0-9]{0,9}$/,
  'review note': /^[1-9][0-9]{0,15}$/,
} as const satisfies Record<NameKind, RegExp>;

/** One forge call: the method, the path with its query, an optional JSON body, the operation and its repository. */
export interface ForgeRequest extends Pick<RestRequest, 'method' | 'path' | 'body' | 'operation'> {
  readonly repository: string;
}

/** One GraphQL call of the forge: the document, its variables, the operation and its repository. */
export interface ForgeQuery {
  readonly operation: string;
  readonly repository: string;
  readonly document: string;
  readonly variables: Readonly<Record<string, unknown>>;
}

/**
 * Checks the repository and every other name a call puts in its path, before anything is sent.
 * @param operation The operation that needs them.
 * @param names Each name with its kind; branch names follow git's rules in GitHub's character set.
 * @returns Nothing, or `error_github_name_invalid` for the first bad name, never sent.
 */
export function validNames(
  operation: string,
  names: readonly (readonly [NameKind, string])[],
): Result<void, ProviderError> {
  const bad = names.find(([kind, value]) => !namePatterns[kind].test(value));
  if (bad === undefined) return ok(undefined);
  const [what, value] = bad;
  const shown = JSON.stringify(value.slice(0, 120));
  const found = problem(errors, 'error_github_name_invalid', { what, value: shown, operation });
  return err(notSent(found, { operation, target: undefined, read: false }));
}

/**
 * Builds the failure of a call whose signal was aborted before it was sent.
 * @param call The call.
 * @param signal The aborted signal.
 * @returns A permanent, unsent unavailable failure.
 */
function cancelled(call: Call, signal: AbortSignal): ProviderError {
  const found = problem(errors, 'error_github_unavailable', { operation: call.operation });
  return notSent(found, call, signal.reason);
}

/**
 * Sends one REST call about a repository and parses the answer; an aborted signal sends nothing.
 * @param context The token and the fetcher.
 * @param request The method, path, body, operation and repository.
 * @param schema The answer's schema.
 * @param signal Cancels the call.
 * @returns The parsed body, or the classified failure.
 */
export async function send<T>(
  context: GithubForgeContext,
  request: ForgeRequest,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<Result<T, ProviderError>> {
  const { repository, ...shape } = request;
  const call: Call = {
    operation: request.operation,
    target: repository,
    read: request.method === 'GET',
  };
  if (signal.aborted) return err(cancelled(call, signal));
  const token = credentialOf(context);
  const answer = await rest({ ...shape, fetch: context.fetch, token, target: repository }, signal);
  if (!answer.ok) return answer;
  const parsed = schema.safeParse(answer.value.body);
  return parsed.success ? ok(parsed.data) : err(badAnswer(call, parsed.error.issues));
}

/**
 * Sends one GraphQL document about a repository and parses its data; an aborted signal sends nothing.
 * @param context The token and the fetcher.
 * @param request The document, its variables, the operation and the repository.
 * @param schema The data's schema.
 * @param signal Cancels the call.
 * @returns The parsed data, or the classified failure.
 */
export async function query<T>(
  context: GithubForgeContext,
  request: ForgeQuery,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<Result<T, ProviderError>> {
  const call: Call = { operation: request.operation, target: request.repository, read: false };
  if (signal.aborted) return err(cancelled(call, signal));
  const data = await graphql(
    {
      fetch: context.fetch,
      token: credentialOf(context),
      query: request.document,
      variables: request.variables,
      operation: request.operation,
      target: request.repository,
    },
    signal,
  );
  if (!data.ok) return data;
  const parsed = schema.safeParse(data.value);
  return parsed.success ? ok(parsed.data) : err(badAnswer(call, parsed.error.issues));
}
