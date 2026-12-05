import { ok, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { send, validNames, type ForgeRequest, type GithubForgeContext } from './request';

/**
 * Asks GitHub whether a file or folder is on a repository's default branch: the contents API answers 200 when it is and 404 when it is not.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param path The path from the repository's root, with no leading slash and no `.` or `..` part.
 * @param signal Cancels the call.
 * @returns Whether the path is there, or any other failure as GitHub's answer maps it.
 */
export async function hasPath(
  context: GithubForgeContext,
  repository: string,
  path: string,
  signal: AbortSignal,
): Promise<Result<boolean, ProviderError>> {
  const operation = 'repos.contents.get';
  const named = validNames(operation, [
    ['repository', repository],
    ['path', path],
  ]);
  if (!named.ok) return named;
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  const target = `/repos/${repository}/contents/${encoded}`;
  const request = { method: 'GET', path: target, operation, repository } satisfies ForgeRequest;
  const found = await send(context, request, z.unknown(), signal);
  if (found.ok) return ok(true);
  return found.error.code === 'error_github_not_found' ? ok(false) : found;
}
