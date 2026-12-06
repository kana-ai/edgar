import { ok, type ClosedPull, type FilePatch, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { query, send, Sha, validNames, type GithubForgeContext } from './request';

/** How long one repository's list of closed pull requests is reused, in seconds: one pass of the runs that check it. */
const listSeconds = 60;

/** The most pull requests one list reads, newest update first. */
const listLimit = 50;

/** The most files a pull request's list or patches read. */
const fileLimit = 100;

/** The most pull requests whose patches one forge keeps. */
const patchesKept = 500;

/** What one GitHub forge keeps between calls: each repository's closed pull requests with when they were read, and each pull request's patches, which a closed pull request no longer changes. */
export interface ClosedCache {
  readonly lists: Map<string, { readonly at: number; readonly pulls: readonly ClosedPull[] }>;
  readonly patches: Map<string, readonly FilePatch[]>;
}

const closedQuery = `query ($owner: String!, $name: String!, $first: Int!, $files: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: [MERGED, CLOSED], first: $first, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
        number url title merged closedAt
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

/** The data of the GraphQL list. */
const Closed = z.object({
  repository: z.object({
    pullRequests: z.object({ nodes: z.array(ClosedNode).max(listLimit) }),
  }),
});

/** One file of a pull request as the REST list sends it. */
const PullFile = z.object({ filename: z.string().max(1000), patch: z.string().optional() });

/**
 * Maps one GraphQL node to the port's closed pull request: merged or closed, who merged or closed it when GitHub names them, and the commit a merge made.
 * @param node The node.
 * @param closedAt When it closed.
 * @returns The closed pull request.
 */
function toClosed(node: z.output<typeof ClosedNode>, closedAt: string): ClosedPull {
  const closer = node.merged ? node.mergedBy : node.timelineItems.nodes[0]?.actor;
  return {
    number: node.number,
    url: node.url,
    title: node.title,
    state: node.merged ? 'merged' : 'closed',
    closedAt: new Date(closedAt),
    ...(closer === undefined || closer === null ? {} : { closedBy: closer.login }),
    ...(node.merged && node.mergeCommit !== null ? { mergeCommit: node.mergeCommit.oid } : {}),
    paths: (node.files?.nodes ?? []).map((file) => file.path),
  };
}

/**
 * Lists the repository's pull requests merged or closed since a time, newest update first, from one read of the 50 updated last, which every call of the next minute reuses; a failed read is never kept.
 * shortcut: only the 50 closed pull requests updated last are read, and 100 files of each; read more pages once a repository closes more in a month.
 * @param context The token and the fetcher.
 * @param cache The forge's kept lists.
 * @param repository The repository as owner/name.
 * @param since The earliest close to keep.
 * @param signal Cancels the call; one marked background is refused first when the quota runs low.
 * @returns The closed pull requests, or the failure.
 */
export async function closedPulls(
  context: GithubForgeContext,
  cache: ClosedCache,
  repository: string,
  since: Date,
  signal: AbortSignal,
): Promise<Result<readonly ClosedPull[], ProviderError>> {
  const operation = 'pulls.closed';
  const named = validNames(operation, [['repository', repository]]);
  if (!named.ok) return named;
  const kept = cache.lists.get(repository);
  const fresh = kept !== undefined && Date.now() - kept.at < listSeconds * 1000;
  const pulls = fresh ? ok(kept.pulls) : await readClosed(context, repository, signal);
  if (!pulls.ok) return pulls;
  if (!fresh) cache.lists.set(repository, { at: Date.now(), pulls: pulls.value });
  return ok(pulls.value.filter((pull) => pull.closedAt.getTime() >= since.getTime()));
}

/**
 * Reads the repository's 50 closed pull requests updated last in one GraphQL call.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param signal Cancels the call.
 * @returns The closed pull requests, or the failure.
 */
async function readClosed(
  context: GithubForgeContext,
  repository: string,
  signal: AbortSignal,
): Promise<Result<readonly ClosedPull[], ProviderError>> {
  const [owner = '', name = ''] = repository.split('/');
  const variables = { owner, name, first: listLimit, files: fileLimit };
  const read = await query(
    context,
    { operation: 'pulls.closed', repository, document: closedQuery, variables },
    Closed,
    signal,
  );
  if (!read.ok) return read;
  return ok(
    read.value.repository.pullRequests.nodes.flatMap((node) =>
      node.closedAt === null ? [] : [toClosed(node, node.closedAt)],
    ),
  );
}

/**
 * Reads the files a pull request changes, each with its patch, from GitHub's first page of 100; a pull request read once is kept, and the oldest kept is dropped past 500.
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
  cache.patches.set(key, files);
  const oldest = cache.patches.keys().next();
  if (cache.patches.size > patchesKept && oldest.done !== true) cache.patches.delete(oldest.value);
  return ok(files);
}
