import { ok, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { send, validNames, type ForgeRequest, type GithubForgeContext } from './request';

/** The largest file whose text is read, in bytes; GitHub sends no content past 1 MiB either. */
const fileLimit = 1_048_576;

/** A file as the contents API answers it; a folder answers a list, which does not match. */
const File = z.object({
  type: z.literal('file'),
  size: z.int().min(0),
  encoding: z.string().max(20).optional(),
  content: z
    .string()
    .max(2 * fileLimit)
    .optional(),
});

/**
 * Reads the text of a file on a repository's default branch through the contents API: a file of at most 1 MiB is decoded, and a 404, a folder or a larger file is no file.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param path The path from the repository's root, with no leading slash and no `.` or `..` part.
 * @param signal Cancels the call.
 * @returns The text, undefined when no such file is there, or any other failure as GitHub's answer maps it.
 */
export async function fileText(
  context: GithubForgeContext,
  repository: string,
  path: string,
  signal: AbortSignal,
): Promise<Result<string | undefined, ProviderError>> {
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
  if (!found.ok) return found.error.code === 'error_github_not_found' ? ok(undefined) : found;
  const file = File.safeParse(found.value);
  if (!file.success || file.data.size > fileLimit || file.data.encoding !== 'base64')
    return ok(undefined);
  return ok(Buffer.from(file.data.content ?? '', 'base64').toString('utf8'));
}
