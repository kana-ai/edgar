import { ok, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { send, Sha, validNames, type GithubForgeContext } from './request';

const Comparison = z.object({ status: z.enum(['ahead', 'identical', 'behind', 'diverged']) });

/**
 * Asks GitHub whether a commit holds another: comparing `ancestor...commit` says `ahead` or `identical` when it does, `behind` or `diverged` when it does not; one commit per page keeps the answer small.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param ancestor The commit that should be held, as a full sha.
 * @param commit The commit to look in, as a full sha or the short id a deployer recorded, which GitHub resolves; a short id that names more than one commit is `error_github_not_found`.
 * @param signal Cancels the call.
 * @returns Whether `commit` holds `ancestor`, or the failure; a commit GitHub does not know is `error_github_not_found`.
 */
export async function contains(
  context: GithubForgeContext,
  repository: string,
  ancestor: string,
  commit: string,
  signal: AbortSignal,
): Promise<Result<boolean, ProviderError>> {
  const operation = 'repos.compare';
  const named = validNames(operation, [
    ['repository', repository],
    ['commit', ancestor],
    ['commit id', commit],
  ]);
  if (!named.ok) return named;
  const path = `/repos/${repository}/compare/${ancestor}...${commit}?per_page=1`;
  const compared = await send(
    context,
    { method: 'GET', path, operation, repository },
    Comparison,
    signal,
  );
  if (!compared.ok) return compared;
  return ok(compared.value.status === 'ahead' || compared.value.status === 'identical');
}

const Found = z.object({ sha: Sha });

/** The codes of a commit read that mean the repository does not hold the commit: GitHub answers 422 for an id it does not know there. A 404, a repository it cannot see, is passed through, since it says nothing about the commit. */
const absent: ReadonlySet<string> = new Set(['error_github_invalid']);

/**
 * Asks GitHub whether a repository holds a commit, by reading it with one changed file per page so the answer stays small.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param commit The commit, as a full sha or a short id of at least 7 hex digits.
 * @param signal Cancels the call.
 * @returns The commit's full id when GitHub finds it there, undefined when it answers that it does not, or any other failure.
 */
export async function hasCommit(
  context: GithubForgeContext,
  repository: string,
  commit: string,
  signal: AbortSignal,
): Promise<Result<string | undefined, ProviderError>> {
  const operation = 'repos.commits.get';
  const named = validNames(operation, [
    ['repository', repository],
    ['commit id', commit],
  ]);
  if (!named.ok) return named;
  const path = `/repos/${repository}/commits/${commit}?per_page=1`;
  const found = await send(context, { method: 'GET', path, operation, repository }, Found, signal);
  if (found.ok) return ok(found.value.sha);
  return absent.has(found.error.code) ? ok(undefined) : found;
}
