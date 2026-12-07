import { ok, type OpenPull, type OpenPulls, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { fileLimit, listSeconds, seenAt, type ClosedCache } from './closed';
import { query, Sha, validNames, type GithubForgeContext } from './request';

/** The open pull requests one page of the list reads, oldest first. */
const pageSize = 50;

/** The most pages one list reads; past them the list says it is cut. */
const pageLimit = 10;

/** How much of a pull request's description the list keeps, in characters. */
const bodyLimit = 500;

const openQuery = `query ($owner: String!, $name: String!, $first: Int!, $files: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    isPrivate
    pullRequests(states: [OPEN], first: $first, after: $after, orderBy: {field: CREATED_AT, direction: ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number url title headRefName headRefOid baseRefName isCrossRepository updatedAt bodyText
        files(first: $files) { totalCount nodes { path } }
      }
    }
  }
}`;

/** One open pull request as the GraphQL list sends it, with whether its head is in another repository. */
const OpenNode = z.object({
  number: z.int().min(1),
  url: z.url().max(2000),
  title: z.string().max(1000),
  headRefName: z.string().max(1000),
  headRefOid: Sha,
  baseRefName: z.string().max(1000),
  isCrossRepository: z.boolean(),
  updatedAt: z.iso.datetime(),
  bodyText: z.string().max(262_144),
  files: z
    .object({
      totalCount: z.int().min(0),
      nodes: z.array(z.object({ path: z.string().max(1000) })).max(fileLimit),
    })
    .nullable()
    .default(null),
});

/** The data of one page of the GraphQL list. */
const OpenPage = z.object({
  repository: z.object({
    isPrivate: z.boolean(),
    pullRequests: z.object({
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().max(200).nullable() }),
      nodes: z.array(OpenNode).max(pageSize),
    }),
  }),
});

/**
 * Reads one page of a repository's open pull requests, oldest first, and notes the head each is at, as `seenAt` says.
 * @param context The token and the fetcher.
 * @param cache The forge's kept patches and heads.
 * @param repository The repository as owner/name.
 * @param after The cursor the page starts after, null for the first.
 * @param signal Cancels the call.
 * @returns The page's pull requests, the cursor of the next page, null when the list ends there, and whether the repository is private, or the failure.
 */
async function readPage(
  context: GithubForgeContext,
  cache: ClosedCache,
  repository: string,
  after: string | null,
  signal: AbortSignal,
): Promise<
  Result<
    { readonly pulls: OpenPull[]; readonly next: string | null; readonly private: boolean },
    ProviderError
  >
> {
  const [owner = '', name = ''] = repository.split('/');
  const variables = { owner, name, first: pageSize, files: fileLimit, after };
  const read = await query(
    context,
    { operation: 'pulls.open', repository, document: openQuery, variables },
    OpenPage,
    signal,
  );
  if (!read.ok) return read;
  const { nodes, pageInfo } = read.value.repository.pullRequests;
  const pulls = nodes.map((node) => {
    seenAt(cache, `${repository}#${node.number}`, node.headRefOid);
    return {
      number: node.number,
      url: node.url,
      title: node.title,
      head: node.headRefName,
      headSha: node.headRefOid,
      base: node.baseRefName,
      fork: node.isCrossRepository,
      updatedAt: new Date(node.updatedAt),
      body: node.bodyText.slice(0, bodyLimit),
      paths: (node.files?.nodes ?? []).map((file) => file.path),
      filesCut: (node.files?.totalCount ?? 0) > (node.files?.nodes.length ?? 0),
    };
  });
  const next = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  return ok({ pulls, next, private: read.value.repository.isPrivate });
}

/**
 * Lists a repository's open pull requests into any branch, oldest first, page by page, at most 10 pages of 50, saying whether the list is whole and whether the repository is private, so a reader needs no other call to tell; a list kept from the last minute answers, and a failed read is never kept.
 * shortcut: past 500 open pull requests, and past 100 files of one, the rest is not read; the list says it is cut, so the reader notes it.
 * @param context The token and the fetcher.
 * @param cache The forge's kept lists.
 * @param repository The repository as owner/name.
 * @param signal Cancels the calls; one marked background is refused first when the quota runs low.
 * @returns The open pull requests and whether that is all of them, or the failure.
 */
export async function openPulls(
  context: GithubForgeContext,
  cache: ClosedCache,
  repository: string,
  signal: AbortSignal,
): Promise<Result<OpenPulls, ProviderError>> {
  const named = validNames('pulls.open', [['repository', repository]]);
  if (!named.ok) return named;
  const kept = cache.open.get(repository);
  if (kept !== undefined && Date.now() - kept.at < listSeconds * 1000) return ok(kept.list);
  const pulls: OpenPull[] = [];
  let after: string | null = null;
  let hidden = true;
  for (let page = 0; page < pageLimit; page += 1) {
    const read: Awaited<ReturnType<typeof readPage>> = await readPage(
      context,
      cache,
      repository,
      after,
      signal,
    );
    if (!read.ok) return read;
    pulls.push(...read.value.pulls);
    hidden = read.value.private;
    after = read.value.next;
    if (after === null) break;
  }
  const list = { pulls, complete: after === null, private: hidden };
  cache.open.set(repository, { at: Date.now(), list });
  return ok(list);
}
