import { ok, type CommitRequest, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { accountPath, credentialOf } from '../client/token';
import { query, send, Sha, validNames, type GithubForgeContext } from './request';
import { commitByTree } from './tree';

/** The most base64 bytes of file contents one commit sends inline through GraphQL's createCommitOnBranch. GitHub documents no exact body limit for its GraphQL endpoint, so a commit above 2 MiB of encoded contents goes through the Git Data API instead, which uploads each file as its own blob of up to 100 MB. */
export const maximumInlineBytes = 2_097_152;

const createCommit = `mutation ($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid } }
}`;

const Created = z.object({ createCommitOnBranch: z.object({ commit: z.object({ oid: Sha }) }) });

const Account = z.object({
  id: z.int().min(1),
  login: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,98}[A-Za-z0-9])?(?:\[bot\])?$/),
  name: z
    .string()
    .max(255)
    .regex(/^[^\r\n<>]+$/)
    .nullish()
    .catch(null),
});

/**
 * Ends each commit message, the earlier commits' too, with the Signed-off-by trailer of the account the forge commits as, the token's user or the App's bot, with the no-reply email GitHub gives that account.
 * @param context The token and the fetcher.
 * @param request The commit.
 * @param signal Cancels the call.
 * @returns The commit with the trailers, the same commit when it asks for no sign-off, or the failure.
 */
async function signedOff(
  context: GithubForgeContext,
  request: CommitRequest,
  signal: AbortSignal,
): Promise<Result<CommitRequest, ProviderError>> {
  if (request.signOff !== true) return ok(request);
  const path = await accountPath(credentialOf(context));
  if (!path.ok) return path;
  const { repository } = request;
  const operation = 'user.get';
  const account = await send(
    context,
    { method: 'GET', path: path.value, operation, repository },
    Account,
    signal,
  );
  if (!account.ok) return account;
  const { id, login, name } = account.value;
  const trailer = `Signed-off-by: ${name ?? login} <${id}+${login}@users.noreply.github.com>`;
  const signed = (message: string): string => `${message.trimEnd()}\n\n${trailer}`;
  const history = request.history?.map((earlier) => ({
    ...earlier,
    message: signed(earlier.message),
  }));
  return ok({
    ...request,
    message: signed(request.message),
    ...(history === undefined ? {} : { history }),
  });
}

/**
 * Builds createCommitOnBranch's input: the branch, the expected head, the message split into headline and body, and the file changes in base64.
 * @param request The commit.
 * @returns The mutation's input.
 */
function inputOf(request: CommitRequest): Readonly<Record<string, unknown>> {
  const [headline = '', ...rest] = request.message.split('\n');
  const body = rest.join('\n').trim();
  const additions = request.files.flatMap((file) =>
    file.contents === null
      ? []
      : [{ path: file.path, contents: Buffer.from(file.contents).toString('base64') }],
  );
  const deletions = request.files.flatMap((file) =>
    file.contents === null ? [{ path: file.path }] : [],
  );
  return {
    branch: { repositoryNameWithOwner: request.repository, branchName: request.branch },
    expectedHeadOid: request.expectedHead,
    message: body === '' ? { headline } : { headline, body },
    fileChanges: { additions, deletions },
  };
}

/**
 * Commits files on a branch whose message is final, inline or through the Git Data API by size; a merge commit, and a commit with earlier commits under it, always go through the Git Data API, since createCommitOnBranch makes one commit with one parent.
 * @param context The token and the fetcher.
 * @param request The commit.
 * @param signal Cancels the calls.
 * @returns The new commit, or the failure.
 */
async function sendCommit(
  context: GithubForgeContext,
  request: CommitRequest,
  signal: AbortSignal,
): Promise<Result<{ readonly sha: string }, ProviderError>> {
  const operation = 'commits.create';
  const encoded = request.files.reduce(
    (total, file) =>
      total + (file.contents === null ? 0 : Math.ceil(file.contents.byteLength / 3) * 4),
    0,
  );
  const layered = (request.history?.length ?? 0) > 0;
  if (encoded > maximumInlineBytes || request.merge !== undefined || layered)
    return commitByTree(context, request, signal);
  const variables = { input: inputOf(request) };
  const created = await query(
    context,
    { operation, repository: request.repository, document: createCommit, variables },
    Created,
    signal,
  );
  return created.ok ? ok({ sha: created.value.createCommitOnBranch.commit.oid }) : created;
}

/**
 * Commits files on a branch, refused by GitHub when the branch moved since the expected head, ending its message with a Signed-off-by trailer when it asks for one; a commit above `maximumInlineBytes` goes through the Git Data API.
 * @param context The token and the fetcher.
 * @param request The repository, branch, expected head, message and files.
 * @param signal Cancels the calls.
 * @returns The new commit, or the failure; a moved branch is `error_github_conflict`.
 */
export async function commit(
  context: GithubForgeContext,
  request: CommitRequest,
  signal: AbortSignal,
): Promise<Result<{ readonly sha: string }, ProviderError>> {
  const operation = 'commits.create';
  const named = validNames(operation, [
    ['repository', request.repository],
    ['branch', request.branch],
    ['commit', request.expectedHead],
    ['commit', request.merge ?? request.expectedHead],
  ]);
  if (!named.ok) return named;
  const signed = await signedOff(context, request, signal);
  if (!signed.ok) return signed;
  return sendCommit(context, signed.value, signal);
}
