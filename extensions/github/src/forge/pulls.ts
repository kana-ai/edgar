import {
  marker,
  ok,
  type BodyEdit,
  type OpenRequest,
  type ProviderError,
  type PullRequest,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { query, send, Sha, validNames, type GithubForgeContext } from './request';

/** A pull request as GitHub sends it, alone or in a list. */
export const Pull = z.object({
  number: z.int().min(1),
  node_id: z.string().min(1).max(200),
  html_url: z.url().max(2000),
  state: z.enum(['open', 'closed']),
  draft: z.boolean().default(false),
  merged_at: z.iso.datetime().nullable(),
  merge_commit_sha: Sha.nullable().default(null),
  mergeable: z.boolean().nullable().default(null),
  mergeable_state: z.string().max(50).nullable().default(null),
  head: z.object({
    ref: z.string().max(255),
    sha: Sha,
    repo: z
      .object({ full_name: z.string().max(140) })
      .nullable()
      .default(null),
  }),
  user: z.object({ id: z.int() }).nullable().default(null),
  base: z
    .object({
      ref: z.string().max(255).optional(),
      repo: z.object({ private: z.boolean().optional() }),
    })
    .optional(),
  body: z.string().nullable().default(null),
});

const markReady = `mutation ($input: MarkPullRequestReadyForReviewInput!) {
  markPullRequestReadyForReview(input: $input) { pullRequest { isDraft } }
}`;

const Ready = z.object({
  markPullRequestReadyForReview: z.object({ pullRequest: z.object({ isDraft: z.literal(false) }) }),
});

const convertDraft = `mutation ($input: ConvertPullRequestToDraftInput!) {
  convertPullRequestToDraft(input: $input) { pullRequest { isDraft } }
}`;

const Drafted = z.object({
  convertPullRequestToDraft: z.object({ pullRequest: z.object({ isDraft: z.literal(true) }) }),
});

/**
 * Reads GitHub's word on whether a pull request merges into its base: a conflict only when it says not mergeable and dirty; null, which GitHub sends while it computes and in lists, is unknown.
 * @param pull The pull request as GitHub sends it.
 * @returns Mergeable, conflicting or unknown.
 */
function mergeableOf(pull: z.output<typeof Pull>): NonNullable<PullRequest['mergeable']> {
  if (pull.mergeable === true) return 'mergeable';
  return pull.mergeable === false && pull.mergeable_state === 'dirty' ? 'conflicting' : 'unknown';
}

/**
 * Maps GitHub's pull request to the port's; merged only when GitHub gives a merge time, and only then with the commit it merged as, since GitHub also names a test merge for an open one; private when its base repository is; the head's repository, the author's id and the branch it goes into only when GitHub names them, never for a deleted fork or account.
 * @param pull The pull request as GitHub sends it.
 * @returns The pull request.
 */
function toPull(pull: z.output<typeof Pull>): PullRequest {
  const hidden = pull.base?.repo.private;
  return {
    number: pull.number,
    url: pull.html_url,
    head: pull.head.ref,
    headSha: pull.head.sha,
    ...(pull.head.repo === null ? {} : { headRepository: pull.head.repo.full_name }),
    ...(pull.user === null ? {} : { author: String(pull.user.id) }),
    ...(pull.base?.ref === undefined ? {} : { base: pull.base.ref }),
    draft: pull.draft,
    state: pull.merged_at === null ? pull.state : 'merged',
    mergeable: mergeableOf(pull),
    ...(hidden === undefined ? {} : { private: hidden }),
    ...(pull.merged_at === null || pull.merge_commit_sha === null
      ? {}
      : { mergeCommit: pull.merge_commit_sha }),
  };
}

/**
 * Reads one pull request by number, with GitHub's own word on whether it was merged.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param number The pull request's number.
 * @param signal Cancels the call.
 * @returns GitHub's pull request as sent, or the failure; a missing one is `error_github_not_found`.
 */
async function read(
  context: GithubForgeContext,
  repository: string,
  number: number,
  signal: AbortSignal,
): Promise<Result<z.output<typeof Pull>, ProviderError>> {
  const operation = 'pulls.get';
  const named = validNames(operation, [
    ['repository', repository],
    ['pull request', String(number)],
  ]);
  if (!named.ok) return named;
  const path = `/repos/${repository}/pulls/${number}`;
  return send(context, { method: 'GET', path, operation, repository }, Pull, signal);
}

/**
 * Reads a pull request by number.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param number The pull request's number.
 * @param signal Cancels the call.
 * @returns The pull request, or the failure; a missing one is `error_github_not_found`, permanent.
 */
export async function pull(
  context: GithubForgeContext,
  repository: string,
  number: number,
  signal: AbortSignal,
): Promise<Result<PullRequest, ProviderError>> {
  const found = await read(context, repository, number, signal);
  return found.ok ? ok(toPull(found.value)) : found;
}

/**
 * Finds the open pull request from a head branch of the repository's owner, so a retry after a crash opens no second one.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param head The head branch.
 * @param signal Cancels the call.
 * @returns The pull request, undefined when none is open, or the failure.
 */
export async function findPull(
  context: GithubForgeContext,
  repository: string,
  head: string,
  signal: AbortSignal,
): Promise<Result<PullRequest | undefined, ProviderError>> {
  const operation = 'pulls.list';
  const named = validNames(operation, [
    ['repository', repository],
    ['branch', head],
  ]);
  if (!named.ok) return named;
  const owner = repository.slice(0, repository.indexOf('/'));
  const search = new URLSearchParams({ head: `${owner}:${head}`, state: 'open', per_page: '10' });
  const path = `/repos/${repository}/pulls?${search.toString()}`;
  const found = await send(
    context,
    { method: 'GET', path, operation, repository },
    z.array(Pull).max(10),
    signal,
  );
  if (!found.ok) return found;
  const first = found.value[0];
  return ok(first === undefined ? undefined : toPull(first));
}

/**
 * Opens a pull request ready for review, never a draft; GitHub refuses a second one from the same head as a conflict.
 * @param context The token and the fetcher.
 * @param request The repository, head, base, title and body.
 * @param signal Cancels the call.
 * @returns The pull request, or the failure; one already open is `error_github_conflict`.
 */
export async function open(
  context: GithubForgeContext,
  request: OpenRequest,
  signal: AbortSignal,
): Promise<Result<PullRequest, ProviderError>> {
  const operation = 'pulls.create';
  const { repository, head, base, title } = request;
  const named = validNames(operation, [
    ['repository', repository],
    ['branch', head],
    ['branch', base],
  ]);
  if (!named.ok) return named;
  const body = { title, body: request.body, head, base, draft: false };
  const path = `/repos/${repository}/pulls`;
  const opened = await send(
    context,
    { method: 'POST', path, body, operation, repository },
    Pull,
    signal,
  );
  return opened.ok ? ok(toPull(opened.value)) : opened;
}

/**
 * Adds labels to a pull request through its issue; GitHub creates a label the repository does not have yet, and adding one it already has changes nothing.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param number The pull request's number.
 * @param labels The label names.
 * @param signal Cancels the call.
 * @returns Nothing, or the failure.
 */
export async function label(
  context: GithubForgeContext,
  repository: string,
  number: number,
  labels: readonly string[],
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const operation = 'labels.add';
  const named = validNames(operation, [
    ['repository', repository],
    ['pull request', String(number)],
  ]);
  if (!named.ok) return named;
  const path = `/repos/${repository}/issues/${number}/labels`;
  const added = await send(
    context,
    { method: 'POST', path, body: { labels }, operation, repository },
    z.unknown(),
    signal,
  );
  return added.ok ? ok(undefined) : added;
}

/**
 * Sets a pull request's body once per operation: the body is sent with the operation's marker at its end, and a pull request whose body already carries the marker is success, with no write, so a replay never edits twice.
 * @param context The token and the fetcher.
 * @param edit The repository, the pull request's number, the body and the operation id.
 * @param signal Cancels the calls.
 * @returns Nothing, or the failure.
 */
export async function editBody(
  context: GithubForgeContext,
  edit: BodyEdit,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const found = await read(context, edit.repository, edit.pull, signal);
  if (!found.ok) return found;
  const stamp = marker(edit.operationId);
  if (found.value.body?.includes(stamp) === true) return ok(undefined);
  const path = `/repos/${edit.repository}/pulls/${edit.pull}`;
  const body = { body: `${edit.body}\n\n${stamp}` };
  const sent = await send(
    context,
    { method: 'PATCH', path, body, operation: 'pulls.update', repository: edit.repository },
    z.unknown(),
    signal,
  );
  return sent.ok ? ok(undefined) : sent;
}

/**
 * Marks a draft ready for review by its node id; a pull request already ready, or merged or closed, is success, with no mutation, and so is a refused mutation once a second read shows it merged or closed meanwhile.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param number The pull request's number.
 * @param signal Cancels the calls.
 * @returns Nothing, or the failure.
 */
export async function ready(
  context: GithubForgeContext,
  repository: string,
  number: number,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const found = await read(context, repository, number, signal);
  if (!found.ok) return found;
  if (found.value.state !== 'open' || !found.value.draft) return ok(undefined);
  const variables = { input: { pullRequestId: found.value.node_id } };
  const marked = await query(
    context,
    { operation: 'pulls.ready', repository, document: markReady, variables },
    Ready,
    signal,
  );
  return marked.ok ? ok(undefined) : closedMeanwhile(context, repository, number, marked, signal);
}

/**
 * Turns a pull request ready for review back into a draft by its node id; one already a draft, or merged or closed, is success, with no mutation, and so is a refused mutation once a second read shows it merged or closed meanwhile.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param number The pull request's number.
 * @param signal Cancels the calls.
 * @returns Nothing, or the failure.
 */
export async function toDraft(
  context: GithubForgeContext,
  repository: string,
  number: number,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const found = await read(context, repository, number, signal);
  if (!found.ok) return found;
  if (found.value.state !== 'open' || found.value.draft) return ok(undefined);
  const variables = { input: { pullRequestId: found.value.node_id } };
  const converted = await query(
    context,
    { operation: 'pulls.to_draft', repository, document: convertDraft, variables },
    Drafted,
    signal,
  );
  return converted.ok
    ? ok(undefined)
    : closedMeanwhile(context, repository, number, converted, signal);
}

/**
 * Reads a pull request again after GitHub refused to change it: merged or closed meanwhile is success, as nothing is left to change; otherwise the refusal stands.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param number The pull request's number.
 * @param refused The refusal.
 * @param signal Cancels the read.
 * @returns Nothing, or the refusal.
 */
async function closedMeanwhile(
  context: GithubForgeContext,
  repository: string,
  number: number,
  refused: { readonly ok: false; readonly error: ProviderError },
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const again = await read(context, repository, number, signal);
  return again.ok && again.value.state !== 'open' ? ok(undefined) : refused;
}

/**
 * Closes an open pull request without merging it; one already closed or merged is success, with no write, and so is one GitHub refuses to close because it was merged or closed meanwhile, as a second read shows.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param number The pull request's number.
 * @param signal Cancels the calls.
 * @returns Nothing, or the failure.
 */
export async function close(
  context: GithubForgeContext,
  repository: string,
  number: number,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const found = await read(context, repository, number, signal);
  if (!found.ok) return found;
  if (found.value.state !== 'open') return ok(undefined);
  const path = `/repos/${repository}/pulls/${number}`;
  const body = { state: 'closed' };
  const sent = await send(
    context,
    { method: 'PATCH', path, body, operation: 'pulls.update', repository },
    z.unknown(),
    signal,
  );
  if (sent.ok) return ok(undefined);
  if (sent.error.code !== 'error_github_invalid' && sent.error.code !== 'error_github_conflict')
    return sent;
  const again = await read(context, repository, number, signal);
  return again.ok && again.value.state !== 'open' ? ok(undefined) : sent;
}
