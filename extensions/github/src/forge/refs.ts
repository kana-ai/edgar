import { ok, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { send, Sha, validNames, type GithubForgeContext } from './request';

const Ref = z.object({ ref: z.string().max(300), object: z.object({ sha: Sha }) });

const Branch = z.object({ name: z.string().max(255), protected: z.boolean() });

const Repository = z.object({ private: z.boolean() });

/**
 * Reads the commit a branch points at; GitHub answers 404 for a missing branch and for a repository the token cannot see alike.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param branch The branch.
 * @param signal Cancels the call.
 * @returns The commit, undefined when there is no such branch, or the failure.
 */
export async function head(
  context: GithubForgeContext,
  repository: string,
  branch: string,
  signal: AbortSignal,
): Promise<Result<string | undefined, ProviderError>> {
  const operation = 'refs.get';
  const named = validNames(operation, [
    ['repository', repository],
    ['branch', branch],
  ]);
  if (!named.ok) return named;
  const path = `/repos/${repository}/git/ref/heads/${branch}`;
  const found = await send(context, { method: 'GET', path, operation, repository }, Ref, signal);
  if (found.ok) return ok(found.value.object.sha);
  return found.error.code === 'error_github_not_found' ? ok(undefined) : found;
}

/**
 * Creates a branch at a commit; when GitHub says it already exists, reads it: at the same commit that is success, at another a conflict.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param name The branch.
 * @param sha The commit it starts at.
 * @param signal Cancels the calls.
 * @returns Nothing, or the failure.
 */
export async function branch(
  context: GithubForgeContext,
  repository: string,
  name: string,
  sha: string,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const operation = 'refs.create';
  const named = validNames(operation, [
    ['repository', repository],
    ['branch', name],
    ['commit', sha],
  ]);
  if (!named.ok) return named;
  const body = { ref: `refs/heads/${name}`, sha };
  const path = `/repos/${repository}/git/refs`;
  const created = await send(
    context,
    { method: 'POST', path, body, operation, repository },
    Ref,
    signal,
  );
  if (created.ok) return ok(undefined);
  if (created.error.code !== 'error_github_conflict') return created;
  const existing = await head(context, repository, name, signal);
  if (!existing.ok) return existing;
  return existing.value === sha ? ok(undefined) : created;
}

/**
 * Reads whether GitHub protects a branch, by any branch protection rule or ruleset.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param name The branch.
 * @param signal Cancels the call.
 * @returns Whether it is protected, or the failure; a missing branch is `error_github_not_found`.
 */
export async function branchProtected(
  context: GithubForgeContext,
  repository: string,
  name: string,
  signal: AbortSignal,
): Promise<Result<boolean, ProviderError>> {
  const operation = 'repos.branches.get';
  const named = validNames(operation, [
    ['repository', repository],
    ['branch', name],
  ]);
  if (!named.ok) return named;
  const path = `/repos/${repository}/branches/${name}`;
  const found = await send(context, { method: 'GET', path, operation, repository }, Branch, signal);
  return found.ok ? ok(found.value.protected) : found;
}

/**
 * Reads whether a repository is private, as GitHub marks it, the same mark a pull request's base repository carries.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param signal Cancels the call.
 * @returns Whether it is private, or the failure; a repository the token cannot see is `error_github_not_found`.
 */
export async function repositoryPrivate(
  context: GithubForgeContext,
  repository: string,
  signal: AbortSignal,
): Promise<Result<boolean, ProviderError>> {
  const operation = 'repos.get';
  const named = validNames(operation, [['repository', repository]]);
  if (!named.ok) return named;
  const path = `/repos/${repository}`;
  const found = await send(
    context,
    { method: 'GET', path, operation, repository },
    Repository,
    signal,
  );
  return found.ok ? ok(found.value.private) : found;
}
