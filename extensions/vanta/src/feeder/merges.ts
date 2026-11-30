import { err, ok, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { githubVendor, type GithubReader } from '../client/github';
import type { Call } from '../client/mapping';
import type { Entity } from './item';

/** The most reviews or matching merges read for one pull request or title; more is taken as not internal. */
const readLimit = 100;

/** The most merges under one title checked for an approval. */
const mergeLimit = 10;

const pullName = /^([A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100})#([0-9]{1,9})$/;

const searchPrefix = 'https://api.github.com/repos/';

const Organization = z.object({
  public_repos: z.int().min(0),
  total_private_repos: z.int().min(0).nullish(),
});

const RepositorySearch = z.object({ total_count: z.int().min(0), incomplete_results: z.boolean() });

const Installation = z.object({
  repository_selection: z.enum(['all', 'selected']),
  repositories: z.array(z.object({ owner: z.object({ login: z.string().max(100) }) })).max(1),
});

const IssueSearch = z.object({
  total_count: z.int().min(0),
  incomplete_results: z.boolean(),
  items: z
    .array(
      z.object({
        number: z.int().min(1),
        title: z.string().max(1000),
        repository_url: z.string().max(500),
      }),
    )
    .max(readLimit),
});

const Reviews = z.array(z.object({ state: z.string().max(40) })).max(readLimit);

const Pull = z.object({ merged_at: z.string().max(40).nullable() });

/**
 * Reads one GitHub resource in the shape given; one GitHub does not find is nothing.
 * @param github The reader.
 * @param call The call, with its path and query.
 * @param shape The shape of the answer.
 * @param signal Cancels the call.
 * @returns The answer, undefined when not found, or the classified failure.
 */
async function read<Shape>(
  github: GithubReader,
  call: Call & { readonly path: string; readonly query?: Record<string, string> },
  shape: z.ZodType<Shape>,
  signal: AbortSignal,
): Promise<Result<Shape | undefined, ProviderError>> {
  const query = new URLSearchParams(call.query);
  const answer = await github.get(call, call.path, query, signal);
  if (!answer.ok)
    return answer.error.code === 'error_vanta_github_not_found' ? ok(undefined) : answer;
  const parsed = shape.safeParse(answer.value.json);
  return parsed.success ? ok(parsed.data) : err(githubVendor.badAnswer(call, parsed.error.issues));
}

/**
 * Tells whether a merged pull request went in without an approval, by its reviews.
 * @param github The reader.
 * @param repository Its repository, as owner/name.
 * @param number Its number.
 * @param signal Cancels the call.
 * @returns True when no review approved it, false when one did or there are too many to read.
 */
async function unapproved(
  github: GithubReader,
  repository: string,
  number: number,
  signal: AbortSignal,
): Promise<Result<boolean, ProviderError>> {
  const path = `/repos/${repository}/pulls/${number}/reviews`;
  const target = `${repository}#${number}`;
  const call = {
    operation: 'github.reviews',
    target,
    path,
    query: { per_page: String(readLimit) },
  };
  const reviews = await read(github, call, Reviews, signal);
  if (!reviews.ok) return reviews;
  const list = reviews.value;
  return ok(
    list !== undefined &&
      list.length < readLimit &&
      !list.some((review) => review.state === 'APPROVED'),
  );
}

/**
 * Tells whether a pull request Vanta names as owner/name#number was merged without an approval.
 * @param github The reader.
 * @param repository Its repository, as owner/name.
 * @param number Its number.
 * @param signal Cancels the calls.
 * @returns True when merged and never approved.
 */
async function numberedMerge(
  github: GithubReader,
  repository: string,
  number: number,
  signal: AbortSignal,
): Promise<Result<boolean, ProviderError>> {
  const path = `/repos/${repository}/pulls/${number}`;
  const call = { operation: 'github.pull', target: `${repository}#${number}`, path };
  const pull = await read(github, call, Pull, signal);
  if (!pull.ok) return pull;
  if (pull.value === undefined || pull.value.merged_at === null) return ok(false);
  return unapproved(github, repository, number, signal);
}

/**
 * Tells whether the token is a GitHub App installation on every repository of an organization, for GitHub never gives an installation token the organization's private count; a token that is no installation, or any answer GitHub does not give, says no.
 * @param github The reader.
 * @param owner The organization.
 * @param signal Cancels the call.
 * @returns True only for an installation on all of the owner's repositories.
 */
async function installedOnAll(
  github: GithubReader,
  owner: string,
  signal: AbortSignal,
): Promise<Result<boolean, ProviderError>> {
  const path = '/installation/repositories';
  const call = { operation: 'github.installation', target: owner, path, query: { per_page: '1' } };
  const installation = await read(github, call, Installation, signal);
  const seen = installation.ok ? installation.value : undefined;
  const login = seen?.repositories[0]?.owner.login.toLowerCase();
  return ok(seen?.repository_selection === 'all' && login === owner.toLowerCase());
}

/**
 * Tells whether the token sees every repository of an organization: as many as the organization counts, public and private, so a title merged nowhere else it sees is merged nowhere else.
 * @param github The reader.
 * @param owner The organization.
 * @param signal Cancels the calls.
 * @returns True only when the counts match; false for a user, or when GitHub does not give the token the private count.
 */
async function reaches(
  github: GithubReader,
  owner: string,
  signal: AbortSignal,
): Promise<Result<boolean, ProviderError>> {
  const call = { operation: 'github.organization', target: owner, path: `/orgs/${owner}` };
  const organization = await read(github, call, Organization, signal);
  if (!organization.ok) return organization;
  const counted = organization.value;
  if (typeof counted?.total_private_repos !== 'number')
    return installedOnAll(github, owner, signal);
  const query = { q: `user:${owner} fork:true`, per_page: '1' };
  const listing = {
    operation: 'github.repositories',
    target: owner,
    path: '/search/repositories',
    query,
  };
  const seen = await read(github, listing, RepositorySearch, signal);
  if (!seen.ok) return seen;
  const total = counted.public_repos + counted.total_private_repos;
  return ok(
    seen.value !== undefined && !seen.value.incomplete_results && seen.value.total_count === total,
  );
}

/**
 * Lists the pull requests merged under an exact title in internal repositories without an approval, or none when one was merged under it anywhere else the owners hold.
 * @param github The reader.
 * @param title The title.
 * @param owners The owners of the internal repositories.
 * @param internal The internal repositories, lowercased.
 * @param signal Cancels the calls.
 * @returns The merges, as owner/name#number, or the classified failure.
 */
async function mergedUnder(
  github: GithubReader,
  title: string,
  owners: readonly string[],
  internal: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<Result<readonly string[], ProviderError>> {
  if (title.includes('"')) return ok([]);
  const q = `"${title}" in:title is:pr is:merged ${owners.map((owner) => `user:${owner}`).join(' ')}`;
  const call = {
    operation: 'github.search',
    target: undefined,
    path: '/search/issues',
    query: { q, per_page: String(readLimit) },
  };
  const found = await read(github, call, IssueSearch, signal);
  if (!found.ok) return found;
  const page = found.value;
  if (page === undefined || page.incomplete_results || page.total_count > page.items.length)
    return ok([]);
  const exact = page.items
    .filter((item) => item.title.trim() === title)
    .map((item) => ({ repository: repositoryOf(item.repository_url), number: item.number }));
  if (exact.length > mergeLimit || exact.some((merge) => !internal.has(merge.repository)))
    return ok([]);
  const free: string[] = [];
  for (const merge of exact) {
    const open = await unapproved(github, merge.repository, merge.number, signal);
    if (!open.ok) return open;
    if (open.value) free.push(`${merge.repository}#${merge.number}`);
  }
  return ok(free);
}

/**
 * Reads the repository of a search item from its API URL.
 * @param url The item's repository URL.
 * @returns The repository as owner/name, lowercased, or empty when the URL is not GitHub's.
 */
function repositoryOf(url: string): string {
  return url.startsWith(searchPrefix) ? url.slice(searchPrefix.length).toLowerCase() : '';
}

/**
 * Picks the failing items named by title that are internal merges: only when the token sees every repository of the owners, and only as many items under a title as it has merges.
 * @param github The reader.
 * @param titled The entity ids by title.
 * @param internal The internal repositories, lowercased.
 * @param signal Cancels the calls.
 * @returns The entity ids, or the classified failure.
 */
async function byTitle(
  github: GithubReader,
  titled: ReadonlyMap<string, readonly string[]>,
  internal: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<Result<readonly string[], ProviderError>> {
  if (titled.size === 0) return ok([]);
  const owners = [...new Set([...internal].map((repository) => repository.split('/')[0] ?? ''))];
  for (const owner of owners) {
    const seen = await reaches(github, owner, signal);
    if (!seen.ok || !seen.value) return seen.ok ? ok([]) : seen;
  }
  const ids: string[] = [];
  for (const [title, entities] of titled) {
    const free = await mergedUnder(github, title, owners, internal, signal);
    if (!free.ok) return free;
    if (entities.length <= free.value.length) ids.push(...entities);
  }
  return ok(ids);
}

/**
 * Finds which pull requests a test fails on were merged in an internal repository without an approval, and nowhere else: one Vanta names as owner/name#number is read directly, and one it names by title only when GitHub has it merged under that exact title in an internal repository and in nothing else the owners hold.
 * shortcut: a merge is not remembered across sweeps, and one GitHub has not indexed yet counts as not internal, so its test is filed; keep a record of matched merges per mount if one title is ever matched twice.
 * @param github The reader.
 * @param repositories The internal repositories, as owner/name.
 * @param entities The resources failing the test.
 * @param signal Cancels the calls.
 * @returns The ids of the internal ones, or the classified failure.
 */
export async function internalMerges(
  github: GithubReader,
  repositories: readonly string[],
  entities: readonly Entity[],
  signal: AbortSignal,
): Promise<Result<ReadonlySet<string>, ProviderError>> {
  const internal = new Set(repositories.map((repository) => repository.toLowerCase()));
  const ids = new Set<string>();
  const titled = new Map<string, string[]>();
  for (const entity of entities.filter((each) => /pull request/i.test(each.responseType))) {
    const name = entity.displayName.trim();
    const numbered = pullName.exec(name);
    if (numbered === null) {
      if (name !== '') titled.set(name, [...(titled.get(name) ?? []), entity.id]);
      continue;
    }
    const repository = (numbered[1] ?? '').toLowerCase();
    if (!internal.has(repository)) continue;
    const merged = await numberedMerge(github, repository, Number(numbered[2]), signal);
    if (!merged.ok) return merged;
    if (merged.value) ids.add(entity.id);
  }
  const named = await byTitle(github, titled, internal, signal);
  if (!named.ok) return named;
  return ok(new Set([...ids, ...named.value]));
}
