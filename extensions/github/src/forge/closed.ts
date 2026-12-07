import {
  ok,
  type ClosedPull,
  type ClosedPullsRequest,
  type FilePatch,
  type OpenPulls,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { query, send, Sha, validNames, type GithubForgeContext } from './request';

/** How long one list of closed or open pull requests may answer a reader that takes a kept one, in seconds: one pass of the runs that read it. */
export const listSeconds = 60;

/** The pull requests one page of the list reads, newest update first. */
const pageSize = 50;

/** The most pages one list reads before it stops, whatever time it reached. */
const pageLimit = 10;

/** The most files a pull request's list or patches read. */
export const fileLimit = 100;

/** The most pull requests whose patches, and the most commit pairs whose ancestry, one forge keeps. */
const keptLimit = 500;

/** One kept list: when it was read, back to which time, how many pages it could read, and the pull requests. */
interface KeptList {
  readonly at: number;
  readonly since: number;
  readonly pages: number;
  readonly pulls: readonly ClosedPull[];
}

/** One kept list of a repository's open pull requests: when it was read, and the list. */
interface KeptOpen {
  readonly at: number;
  readonly list: OpenPulls;
}

/** What one GitHub forge keeps between calls: each repository's and branch's closed pull requests, each repository's open ones, each pull request's patches with the head commit a list last saw it at, since an open one changes with each push, and whether one commit holds another, which never changes. */
export interface ClosedCache {
  readonly lists: Map<string, KeptList>;
  readonly open: Map<string, KeptOpen>;
  readonly patches: Map<string, readonly FilePatch[]>;
  readonly heads: Map<string, string>;
  readonly contains: Map<string, boolean>;
}

/**
 * An empty cache for one forge.
 * @returns The cache.
 */
export function closedCache(): ClosedCache {
  return {
    lists: new Map(),
    open: new Map(),
    patches: new Map(),
    heads: new Map(),
    contains: new Map(),
  };
}

const closedQuery = `query ($owner: String!, $name: String!, $base: String!, $first: Int!, $files: Int!, $after: String) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequests(states: [MERGED, CLOSED], baseRefName: $base, first: $first, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number url title merged closedAt updatedAt headRefOid
        mergedBy { login }
        mergeCommit { oid }
        files(first: $files) { nodes { path } }
        timelineItems(itemTypes: [CLOSED_EVENT], last: 1) { nodes { ... on ClosedEvent { actor { login } } } }
      }
    }
  }
}`;

/** An account as GitHub names it in a closed pull request, or null for a deleted one. */
const Actor = z.object({ login: z.string().max(100) }).nullable();

/** One closed pull request as the GraphQL list sends it. */
const ClosedNode = z.object({
  number: z.int().min(1),
  url: z.url().max(2000),
  title: z.string().max(1000),
  merged: z.boolean(),
  closedAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime(),
  headRefOid: Sha,
  mergedBy: Actor.default(null),
  mergeCommit: z.object({ oid: Sha }).nullable().default(null),
  files: z
    .object({ nodes: z.array(z.object({ path: z.string().max(1000) })).max(fileLimit) })
    .nullable()
    .default(null),
  timelineItems: z.object({
    nodes: z.array(z.object({ actor: Actor.default(null) }).partial()).max(1),
  }),
});

/** The data of one page of the GraphQL list. */
const ClosedPage = z.object({
  viewer: z.object({ login: z.string().max(100) }),
  repository: z.object({
    pullRequests: z.object({
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().max(200).nullable() }),
      nodes: z.array(ClosedNode).max(pageSize),
    }),
  }),
});

/** One page read: its closed pull requests and the cursor of the next page, null when the list ends there. */
interface PageRead {
  readonly pulls: readonly ClosedPull[];
  readonly next: string | null;
}

/** One file of a pull request as the REST list sends it. */
const PullFile = z.object({ filename: z.string().max(1000), patch: z.string().optional() });

/**
 * Maps one GraphQL node to the port's closed pull request: merged or closed, who merged or closed it when GitHub names them, whether that is the token's own account, and the commit a merge made.
 * @param node The node.
 * @param closedAt When it closed.
 * @param viewer The login of the token's own account.
 * @returns The closed pull request.
 */
function toClosed(node: z.output<typeof ClosedNode>, closedAt: string, viewer: string): ClosedPull {
  const closer = node.merged ? node.mergedBy : node.timelineItems.nodes[0]?.actor;
  const self = closer !== undefined && closer !== null && closer.login === viewer;
  return {
    number: node.number,
    url: node.url,
    title: node.title,
    state: node.merged ? 'merged' : 'closed',
    closedAt: new Date(closedAt),
    ...(closer === undefined || closer === null ? {} : { closedBy: closer.login }),
    ...(self ? { closedBySelf: true } : {}),
    ...(node.merged && node.mergeCommit !== null ? { mergeCommit: node.mergeCommit.oid } : {}),
    paths: (node.files?.nodes ?? []).map((file) => file.path),
  };
}

/**
 * Lists the repository's pull requests into one branch merged or closed since a time, newest update first: a list kept from the last minute that reaches back as far and read as many pages answers a reader that takes one; any other read goes page by page until a page's last update is older than that time, at most the pages asked for and never past 10 of 50, and is kept. A failed read is never kept.
 * shortcut: past 10 pages, and past 100 files of one pull request, the rest is not read; a match there is missed, so the run goes on as it would without the check.
 * @param context The token and the fetcher.
 * @param cache The forge's kept lists.
 * @param request The repository, the branch, the earliest close and whether a kept list may answer.
 * @param signal Cancels the calls; one marked background is refused first when the quota runs low.
 * @returns The closed pull requests, or the failure.
 */
export async function closedPulls(
  context: GithubForgeContext,
  cache: ClosedCache,
  request: ClosedPullsRequest,
  signal: AbortSignal,
): Promise<Result<readonly ClosedPull[], ProviderError>> {
  const { repository, base } = request;
  const named = validNames('pulls.closed', [
    ['repository', repository],
    ['branch', base],
  ]);
  if (!named.ok) return named;
  const key = `${repository}#${base}`;
  const since = request.since.getTime();
  const kept = cache.lists.get(key);
  const usable =
    !request.fresh &&
    kept !== undefined &&
    kept.since <= since &&
    kept.pages >= request.pages &&
    Date.now() - kept.at < listSeconds * 1000;
  const pulls = usable ? ok(kept.pulls) : await readClosed(context, cache, request, signal);
  if (!pulls.ok) return pulls;
  if (!usable)
    cache.lists.set(key, { at: Date.now(), since, pages: request.pages, pulls: pulls.value });
  return ok(pulls.value.filter((pull) => pull.closedAt.getTime() >= since));
}

/**
 * Reads one page of the closed pull requests into one branch, newest update first, and notes the head each was closed at, as `seenAt` says.
 * @param context The token and the fetcher.
 * @param cache The forge's kept patches and heads.
 * @param request The repository, the branch and the earliest close.
 * @param after The cursor the page starts after, null for the first.
 * @param signal Cancels the call.
 * @returns The page's closed pull requests and the cursor of the next page, null when the list ended or the page reached back past the earliest close, or the failure.
 */
async function readPage(
  context: GithubForgeContext,
  cache: ClosedCache,
  request: ClosedPullsRequest,
  after: string | null,
  signal: AbortSignal,
): Promise<Result<PageRead, ProviderError>> {
  const { repository, base } = request;
  const [owner = '', name = ''] = repository.split('/');
  const variables = { owner, name, base, first: pageSize, files: fileLimit, after };
  const read = await query(
    context,
    { operation: 'pulls.closed', repository, document: closedQuery, variables },
    ClosedPage,
    signal,
  );
  if (!read.ok) return read;
  const { nodes, pageInfo } = read.value.repository.pullRequests;
  const viewer = read.value.viewer.login;
  for (const node of nodes) seenAt(cache, `${repository}#${node.number}`, node.headRefOid);
  const pulls = nodes.flatMap((node) =>
    node.closedAt === null ? [] : [toClosed(node, node.closedAt, viewer)],
  );
  const last = nodes.at(-1);
  const older = last === undefined || Date.parse(last.updatedAt) < request.since.getTime();
  return ok({ pulls, next: older || !pageInfo.hasNextPage ? null : pageInfo.endCursor });
}

/**
 * Reads the closed pull requests into one branch page by page, newest update first, until a page ends before the earliest close wanted, the list ends, or the pages asked for, at most 10, were read; a pull request closed after that time was updated after it too, so none is missed before the limit.
 * @param context The token and the fetcher.
 * @param cache The forge's kept patches and heads.
 * @param request The repository, the branch and the earliest close.
 * @param signal Cancels the calls.
 * @returns The closed pull requests, or the failure.
 */
async function readClosed(
  context: GithubForgeContext,
  cache: ClosedCache,
  request: ClosedPullsRequest,
  signal: AbortSignal,
): Promise<Result<readonly ClosedPull[], ProviderError>> {
  const pulls: ClosedPull[] = [];
  let after: string | null = null;
  for (let page = 0; page < Math.min(request.pages, pageLimit); page += 1) {
    const read: Result<PageRead, ProviderError> = await readPage(
      context,
      cache,
      request,
      after,
      signal,
    );
    if (!read.ok) return read;
    pulls.push(...read.value.pulls);
    if (read.value.next === null) break;
    after = read.value.next;
  }
  return ok(pulls);
}

/**
 * Keeps one answer in a bounded map, dropping the oldest kept past 500.
 * @param map The map.
 * @param key The answer's key.
 * @param value The answer.
 */
function keep<T>(map: Map<string, T>, key: string, value: T): void {
  map.set(key, value);
  const oldest = map.keys().next();
  if (map.size > keptLimit && oldest.done !== true) map.delete(oldest.value);
}

/**
 * Notes the head commit a list saw a pull request at, and drops the patches kept for it when they were read at another head, so a push to an open pull request is never compared by its old change.
 * @param cache The forge's kept patches and heads.
 * @param key The repository and the pull request's number.
 * @param head The head commit the list saw.
 */
export function seenAt(cache: ClosedCache, key: string, head: string): void {
  if (cache.heads.get(key) === head) return;
  cache.patches.delete(key);
  keep(cache.heads, key, head);
}

/**
 * Reads the files a pull request changes, each with its patch, from GitHub's first page of 100; a pull request read once is kept.
 * @param context The token and the fetcher.
 * @param cache The forge's kept patches.
 * @param repository The repository as owner/name.
 * @param number The pull request's number.
 * @param signal Cancels the call; one marked background is refused first when the quota runs low.
 * @returns The files, or the failure.
 */
export async function patches(
  context: GithubForgeContext,
  cache: ClosedCache,
  repository: string,
  number: number,
  signal: AbortSignal,
): Promise<Result<readonly FilePatch[], ProviderError>> {
  const operation = 'pulls.files';
  const named = validNames(operation, [
    ['repository', repository],
    ['pull request', String(number)],
  ]);
  if (!named.ok) return named;
  const key = `${repository}#${number}`;
  const kept = cache.patches.get(key);
  if (kept !== undefined) return ok(kept);
  const path = `/repos/${repository}/pulls/${number}/files?per_page=${fileLimit}`;
  const request = { method: 'GET', path, operation, repository } as const;
  const read = await send(context, request, z.array(PullFile).max(fileLimit), signal);
  if (!read.ok) return read;
  const files = read.value.map(({ filename, patch }) => ({
    path: filename,
    ...(patch === undefined ? {} : { patch }),
  }));
  keep(cache.patches, key, files);
  return ok(files);
}

/**
 * Answers whether one commit holds another from what the forge kept, since ancestry never changes, or else asks and keeps the answer; a failure is never kept.
 * @param cache The forge's kept answers.
 * @param key The repository and the two commits.
 * @param ask Asks the forge.
 * @returns Whether the commit holds the other, or the failure.
 */
export async function keptContains(
  cache: ClosedCache,
  key: string,
  ask: () => Promise<Result<boolean, ProviderError>>,
): Promise<Result<boolean, ProviderError>> {
  const kept = cache.contains.get(key);
  if (kept !== undefined) return ok(kept);
  const asked = await ask();
  if (asked.ok) keep(cache.contains, key, asked.value);
  return asked;
}
