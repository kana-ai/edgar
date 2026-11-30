import { ok, type CommitRequest, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { refsUpdateOperation } from '../client/mapping';
import { query, send, Sha, validNames, type GithubForgeContext } from './request';

const Created = z.object({ sha: Sha });

const Base = z.object({ sha: Sha, tree: z.object({ sha: Sha }) });

const Described = z.object({
  message: z.string().max(65_536),
  parents: z.array(z.object({ sha: Sha })).max(10),
});

/** One entry of a new tree: a blob at a path, or null to delete the path. */
interface TreeEntry {
  readonly path: string;
  readonly mode: '100644';
  readonly type: 'blob';
  readonly sha: string | null;
}

/**
 * Posts one Git Data object and reads back its id.
 * @param context The token and the fetcher.
 * @param request The commit it is part of.
 * @param kind The object kind, as in the API path.
 * @param body The object.
 * @param signal Cancels the call.
 * @returns The new object's id, checked to be 40 hex digits, or the failure.
 */
function post(
  context: GithubForgeContext,
  request: CommitRequest,
  kind: 'blobs' | 'trees' | 'commits',
  body: unknown,
  signal: AbortSignal,
): Promise<Result<z.output<typeof Created>, ProviderError>> {
  const { repository } = request;
  const path = `/repos/${repository}/git/${kind}`;
  const operation = `git.${kind}.create`;
  return send(context, { method: 'POST', path, body, operation, repository }, Created, signal);
}

/**
 * Uploads each new file as a blob, one after another, and lists the tree entries.
 * @param context The token and the fetcher.
 * @param request The commit.
 * @param signal Cancels the calls.
 * @returns The entries, or the first failure.
 */
async function entriesOf(
  context: GithubForgeContext,
  request: CommitRequest,
  signal: AbortSignal,
): Promise<Result<readonly TreeEntry[], ProviderError>> {
  const entries: TreeEntry[] = [];
  for (const file of request.files) {
    const entry = { path: file.path, mode: '100644', type: 'blob' } as const;
    if (file.contents === null) {
      entries.push({ ...entry, sha: null });
      continue;
    }
    const content = Buffer.from(file.contents).toString('base64');
    const blob = await post(context, request, 'blobs', { content, encoding: 'base64' }, signal);
    if (!blob.ok) return blob;
    entries.push({ ...entry, sha: blob.value.sha });
  }
  return ok(entries);
}

const RepositoryId = z.object({ repository: z.object({ id: z.string().min(1).max(200) }) });

const Swapped = z.object({ updateRefs: z.object({ clientMutationId: z.string().nullable() }) });

const repositoryQuery = `query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { id }
}`;

const updateRefs = `mutation ($input: UpdateRefsInput!) {
  updateRefs(input: $input) { clientMutationId }
}`;

/**
 * Moves the branch to the new commit only from the expected head, in one compare-and-swap: GitHub's updateRefs refuses the move when the branch points anywhere else, or when the move is not a fast forward, and both are conflicts.
 * @param context The token and the fetcher.
 * @param request The commit.
 * @param sha The new commit.
 * @param signal Cancels the calls.
 * @returns The new commit, or the failure; a branch that moved is `error_github_conflict`.
 */
async function moved(
  context: GithubForgeContext,
  request: CommitRequest,
  sha: string,
  signal: AbortSignal,
): Promise<Result<{ readonly sha: string }, ProviderError>> {
  const { repository, branch, expectedHead } = request;
  const [owner = '', name = ''] = repository.split('/');
  const found = await query(
    context,
    {
      operation: 'repository.get',
      repository,
      document: repositoryQuery,
      variables: { owner, name },
    },
    RepositoryId,
    signal,
  );
  if (!found.ok) return found;
  const update = {
    name: `refs/heads/${branch}`,
    beforeOid: expectedHead,
    afterOid: sha,
    force: false,
  };
  const input = { repositoryId: found.value.repository.id, refUpdates: [update] };
  const swapped = await query(
    context,
    { operation: refsUpdateOperation, repository, document: updateRefs, variables: { input } },
    Swapped,
    signal,
  );
  return swapped.ok ? ok({ sha }) : swapped;
}

/**
 * Reads a commit's parents, first parent first, and its message.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param sha The commit.
 * @param signal Cancels the call.
 * @returns The parents and the message, or the failure; a missing commit is `error_github_not_found`.
 */
export async function commitOf(
  context: GithubForgeContext,
  repository: string,
  sha: string,
  signal: AbortSignal,
): Promise<
  Result<{ readonly parents: readonly string[]; readonly message: string }, ProviderError>
> {
  const operation = 'git.commits.get';
  const named = validNames(operation, [
    ['repository', repository],
    ['commit', sha],
  ]);
  if (!named.ok) return named;
  const path = `/repos/${repository}/git/commits/${sha}`;
  const found = await send(
    context,
    { method: 'GET', path, operation, repository },
    Described,
    signal,
  );
  if (!found.ok) return found;
  return ok({
    parents: found.value.parents.map((parent) => parent.sha),
    message: found.value.message,
  });
}

/**
 * Commits through the Git Data API: blobs, a tree on the expected head's tree, a commit whose one parent is the expected head, then the branch moved to it only from the expected head, in one compare-and-swap, so a branch that moved meanwhile refuses it as a conflict. A merge commit's tree is built on the merged commit's tree instead, and its parents are the expected head and the merged commit. Every id GitHub returns must be 40 hex digits. shortcut: every file is written with mode 100644, so an executable file rewritten this way loses its executable bit; read the base tree's modes if that ever matters.
 * @param context The token and the fetcher.
 * @param request The commit.
 * @param signal Cancels the calls.
 * @returns The new commit, or the failure; a branch that moved is `error_github_conflict`.
 */
export async function commitByTree(
  context: GithubForgeContext,
  request: CommitRequest,
  signal: AbortSignal,
): Promise<Result<{ readonly sha: string }, ProviderError>> {
  const { repository, expectedHead, merge } = request;
  const path = `/repos/${repository}/git/commits/${merge ?? expectedHead}`;
  const base = await send(
    context,
    { method: 'GET', path, operation: 'git.commits.get', repository },
    Base,
    signal,
  );
  if (!base.ok) return base;
  const entries = await entriesOf(context, request, signal);
  if (!entries.ok) return entries;
  const treeBody = { base_tree: base.value.tree.sha, tree: entries.value };
  const tree = await post(context, request, 'trees', treeBody, signal);
  if (!tree.ok) return tree;
  const commitBody = {
    message: request.message,
    tree: tree.value.sha,
    parents: merge === undefined ? [expectedHead] : [expectedHead, merge],
  };
  const made = await post(context, request, 'commits', commitBody, signal);
  if (!made.ok) return made;
  return moved(context, request, made.value.sha, signal);
}
