import { err, ok, problem, type CommitRequest, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { badAnswer, notSent } from '../client/mapping';
import { errors } from '../error';
import { head } from './refs';
import { send, Sha, type GithubForgeContext } from './request';

const Created = z.object({ sha: Sha });

const Base = z.object({ sha: Sha, tree: z.object({ sha: Sha }) });

const Moved = z.object({ object: z.object({ sha: Sha }) });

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

/**
 * Moves the branch to the new commit only while it is still at the expected head: GitHub's ref update without force refuses only a move that is not a fast forward, so a branch the author force-pushed back to an older commit would take the new commit and bring back the commits they removed. The branch is read right before the move, and one at any other commit, or gone, is a conflict and is not moved.
 * shortcut: GitHub's REST ref update has no compare-and-swap, so a push in the moment between the read and the move is not caught here; createCommitOnBranch's expected head closes it for a commit that fits inline and is not a merge.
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
  const operation = 'git.refs.update';
  const current = await head(context, repository, branch, signal);
  if (!current.ok) return current;
  const call = { operation, target: repository, read: false };
  if (current.value !== expectedHead)
    return err(notSent(problem(errors, 'error_github_conflict', { operation }), call));
  const updated = await send(
    context,
    {
      method: 'PATCH',
      path: `/repos/${repository}/git/refs/heads/${branch}`,
      body: { sha, force: false },
      operation,
      repository,
    },
    Moved,
    signal,
  );
  if (!updated.ok) return updated;
  if (updated.value.object.sha === sha) return ok({ sha });
  return err(badAnswer(call, { moved: updated.value.object.sha }));
}

/**
 * Commits through the Git Data API: blobs, a tree on the expected head's tree, a commit whose one parent is the expected head, then the branch moved to it without force and only while it is still at the expected head, so a branch that moved meanwhile refuses it as a conflict. A merge commit's tree is built on the merged commit's tree instead, and its parents are the expected head and the merged commit. Every id GitHub returns must be 40 hex digits. shortcut: every file is written with mode 100644, so an executable file rewritten this way loses its executable bit; read the base tree's modes if that ever matters.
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
