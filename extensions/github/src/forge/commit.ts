import { ok, type CommitRequest, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { query, Sha, validNames, type GithubForgeContext } from './request';
import { commitByTree } from './tree';

/** The most base64 bytes of file contents one commit sends inline through GraphQL's createCommitOnBranch. GitHub documents no exact body limit for its GraphQL endpoint, so a commit above 2 MiB of encoded contents goes through the Git Data API instead, which uploads each file as its own blob of up to 100 MB. */
export const maximumInlineBytes = 2_097_152;

const createCommit = `mutation ($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid } }
}`;

const Created = z.object({ createCommitOnBranch: z.object({ commit: z.object({ oid: Sha }) }) });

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
 * Commits files on a branch, refused by GitHub when the branch moved since the expected head; a commit above `maximumInlineBytes` goes through the Git Data API.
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
  ]);
  if (!named.ok) return named;
  const encoded = request.files.reduce(
    (total, file) =>
      total + (file.contents === null ? 0 : Math.ceil(file.contents.byteLength / 3) * 4),
    0,
  );
  if (encoded > maximumInlineBytes) return commitByTree(context, request, signal);
  const variables = { input: inputOf(request) };
  const created = await query(
    context,
    { operation, repository: request.repository, document: createCommit, variables },
    Created,
    signal,
  );
  return created.ok ? ok({ sha: created.value.createCommitOnBranch.commit.oid }) : created;
}
