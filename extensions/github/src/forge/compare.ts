import { ok, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { send, validNames, type GithubForgeContext } from './request';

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
