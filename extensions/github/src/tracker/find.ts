import {
  err,
  fromThrowing,
  marker,
  ok,
  problem,
  type Fetcher,
  type OwedWrite,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer, notSent } from '../client/mapping';
import { issueAddress, rest, type IssueAddress, type RestRequest } from '../client/rest';
import { accountPath, credentialOf, type GithubVariables } from '../client/token';
import { errors } from '../error';

/** What the GitHub tracker is built from: the token and the host's fetcher. */
export interface GithubTrackerContext {
  readonly environment: GithubVariables;
  readonly fetch: Fetcher;
}

/** How far before `queuedAt` a read-back looks, to cover a clock that runs ahead of GitHub's. */
export const skewMilliseconds = 300_000;

/** The comment pages a read-back reads before it gives up rather than guess. */
export const maximumCommentPages = 10;

const commentPage = 100;

const Comments = z
  .array(
    z.object({
      user: z.object({ id: z.int() }).nullable(),
      body: z.string().max(1_048_576).nullable(),
    }),
  )
  .max(commentPage);

/** The state and labels of an issue, as GitHub answers for it. */
export const Issue = z.object({
  state: z.string().max(20),
  labels: z.array(z.object({ name: z.string().max(200) })).max(100),
});

const Reactions = z.array(z.object({ user: z.object({ id: z.int() }).nullable() })).max(100);

const Viewer = z.object({ id: z.int() });

const DesiredLabels = z.array(z.string().min(1).max(200)).max(50);

const DesiredMove = z.strictObject({
  state: z.string().min(1).max(200),
  ahead: z.array(z.string().min(1).max(200)).max(10),
  behind: z.array(z.string().min(1).max(200)).max(10).default([]),
  stage: z.string().min(1).max(20).optional(),
});

/** A move of an issue to the label of a stage: the label it sets, the labels of the later stages it leaves an issue in, the labels of the earlier stages it takes off, and the stage, whose `done` closes the issue. */
export type StatusMove = z.output<typeof DesiredMove>;

/** What a move changes on an issue: the labels it adds, the labels it takes off, and whether it closes the issue. */
export interface IssueMove {
  readonly add: readonly string[];
  readonly remove: readonly string[];
  readonly close: boolean;
}

/**
 * Sends one call about an owed write's issue and parses the answer.
 * @param context The token and the fetcher.
 * @param write The owed write.
 * @param request The method, path, body and operation.
 * @param schema The answer's schema.
 * @param signal Cancels the call.
 * @returns The parsed body, or the classified failure.
 */
export async function send<T>(
  context: GithubTrackerContext,
  write: OwedWrite,
  request: Pick<RestRequest, 'method' | 'path' | 'body' | 'operation'>,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<Result<T, ProviderError>> {
  const token = credentialOf(context);
  const answer = await rest(
    { ...request, fetch: context.fetch, token, target: write.target },
    signal,
  );
  if (!answer.ok) return answer;
  const parsed = schema.safeParse(answer.value.body);
  if (parsed.success) return ok(parsed.data);
  const call = {
    operation: request.operation,
    target: write.target,
    read: request.method === 'GET',
  };
  return err(badAnswer(call, parsed.error.issues));
}

/**
 * Parses the label names a `labels` write sets, a JSON array of names.
 * @param write The owed write.
 * @returns The names, or `error_github_desired_invalid`.
 */
export function labelNames(write: OwedWrite): Result<readonly string[], ProviderError> {
  const json = fromThrowing(
    (): unknown => JSON.parse(write.desired),
    () => undefined,
  );
  const parsed = DesiredLabels.safeParse(json.ok ? json.value : undefined);
  if (parsed.success) return ok(parsed.data);
  const found = problem(errors, 'error_github_desired_invalid', {
    slot: write.slot,
    target: write.target,
  });
  return err(
    notSent(
      found,
      { operation: 'labels.set', target: write.target, read: false },
      parsed.error.issues,
    ),
  );
}

/**
 * Parses the move a `status` write makes through its feeder's `statuses`, a JSON object of `state`, `ahead`, `behind` and an optional `stage`.
 * @param write The owed write.
 * @returns The move, or undefined when `desired` is no move, such as `open` or `closed`.
 */
export function statusMove(write: OwedWrite): StatusMove | undefined {
  const json = fromThrowing(
    (): unknown => JSON.parse(write.desired),
    () => undefined,
  );
  const parsed = DesiredMove.safeParse(json.ok ? json.value : undefined);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Plans a move on an issue, since GitHub has no columns: the issue keeps one status label at a time. A closed issue, which a person or the move to done closed, never moves, and neither does an issue with the label of a later stage; otherwise the move adds its label when missing, takes off the labels of earlier stages, and closes the issue on done.
 * @param issue The issue's state and labels.
 * @param move The move.
 * @returns What to change; nothing at all when the issue stays as it is.
 */
export function issueMove(issue: z.output<typeof Issue>, move: StatusMove): IssueMove {
  const still = { add: [], remove: [], close: false };
  if (issue.state === 'closed') return still;
  const same = (name: string, other: string) => name.toLowerCase() === other.toLowerCase();
  const names = issue.labels.map((label) => label.name);
  const present = (wanted: readonly string[]) =>
    names.filter((name) => wanted.some((other) => same(name, other)));
  if (present(move.ahead).length > 0) return still;
  return {
    add: present([move.state]).length > 0 ? [] : [move.state],
    remove: present(move.behind).filter((name) => !same(name, move.state)),
    close: move.stage === 'done',
  };
}

/**
 * Reads the id of Edgar's own account, the token's user or the App's bot, so a read-back counts only what Edgar wrote.
 * @param context The token and the fetcher.
 * @param write The owed write.
 * @param signal Cancels the call.
 * @returns The user id, or the failure.
 */
async function viewerId(
  context: GithubTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<z.output<typeof Viewer>, ProviderError>> {
  const path = await accountPath(credentialOf(context));
  if (!path.ok) return path;
  return send(
    context,
    write,
    { method: 'GET', path: path.value, operation: 'user.get' },
    Viewer,
    signal,
  );
}

/**
 * Reads back a comment: present when a comment by the token's user since the write was queued carries the marker.
 * @param context The token and the fetcher.
 * @param write The owed write.
 * @param address The issue.
 * @param signal Cancels the calls.
 * @returns Present or absent, or the failure; too many comments to read is a failure, never a guess.
 */
async function findComment(
  context: GithubTrackerContext,
  write: OwedWrite,
  address: IssueAddress,
  signal: AbortSignal,
): Promise<Result<'present' | 'absent', ProviderError>> {
  const viewer = await viewerId(context, write, signal);
  if (!viewer.ok) return viewer;
  const tag = marker(write.operationId);
  const since = new Date(write.queuedAt.getTime() - skewMilliseconds).toISOString();
  for (let page = 1; page <= maximumCommentPages; page += 1) {
    const query = new URLSearchParams({ since, per_page: String(commentPage), page: String(page) });
    const path = `${address.path}/comments?${query.toString()}`;
    const found = await send(
      context,
      write,
      { method: 'GET', path, operation: 'comments.list' },
      Comments,
      signal,
    );
    if (!found.ok) return found;
    const ours = found.value.filter((comment) => comment.user?.id === viewer.value.id);
    if (ours.some((comment) => comment.body?.includes(tag) === true)) return ok('present');
    if (found.value.length < commentPage) return ok('absent');
  }
  const incomplete = problem(errors, 'error_github_readback_incomplete', { target: write.target });
  return err(notSent(incomplete, { operation: 'comments.list', target: write.target, read: true }));
}

/**
 * Reads back the "seen" reaction: present when the token's user has an eyes reaction on the issue.
 * shortcut: reads the first 100 eyes reactions only, so on a busier issue it may answer absent and the reaction is sent again, which GitHub takes as a no-op; page on if that ever costs real calls.
 * @param context The token and the fetcher.
 * @param write The owed write.
 * @param address The issue.
 * @param signal Cancels the calls.
 * @returns Present or absent, or the failure.
 */
async function findSeen(
  context: GithubTrackerContext,
  write: OwedWrite,
  address: IssueAddress,
  signal: AbortSignal,
): Promise<Result<'present' | 'absent', ProviderError>> {
  const viewer = await viewerId(context, write, signal);
  if (!viewer.ok) return viewer;
  const path = `${address.path}/reactions?content=eyes&per_page=100`;
  const found = await send(
    context,
    write,
    { method: 'GET', path, operation: 'reactions.list' },
    Reactions,
    signal,
  );
  if (!found.ok) return found;
  return ok(
    found.value.some((reaction) => reaction.user?.id === viewer.value.id) ? 'present' : 'absent',
  );
}

/**
 * Reads back a status or labels write by comparing the issue's field with the desired value; a move through the feeder's `statuses` is present when it would change nothing.
 * @param context The token and the fetcher.
 * @param write The owed write.
 * @param address The issue.
 * @param signal Cancels the call.
 * @returns Present when the field already holds the desired value, or the failure.
 */
async function findField(
  context: GithubTrackerContext,
  write: OwedWrite,
  address: IssueAddress,
  signal: AbortSignal,
): Promise<Result<'present' | 'absent', ProviderError>> {
  const wanted = write.slot === 'labels' ? labelNames(write) : ok([]);
  if (!wanted.ok) return wanted;
  const issue = await send(
    context,
    write,
    { method: 'GET', path: address.path, operation: 'issues.get' },
    Issue,
    signal,
  );
  if (!issue.ok) return issue;
  const move = write.slot === 'status' ? statusMove(write) : undefined;
  if (move !== undefined) {
    const planned = issueMove(issue.value, move);
    const still = planned.add.length === 0 && planned.remove.length === 0 && !planned.close;
    return ok(still ? 'present' : 'absent');
  }
  if (write.slot === 'status')
    return ok(issue.value.state === write.desired ? 'present' : 'absent');
  const have = new Set(issue.value.labels.map((label) => label.name));
  const same =
    have.size === new Set(wanted.value).size && wanted.value.every((name) => have.has(name));
  return ok(same ? 'present' : 'absent');
}

/**
 * Reads back an owed write whose answer was lost.
 * @param context The token and the fetcher.
 * @param write The owed write.
 * @param signal Cancels the calls.
 * @returns Present when GitHub already holds the write, absent when it does not, or the failure.
 */
export async function readBack(
  context: GithubTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<'present' | 'absent', ProviderError>> {
  const address = issueAddress(write.target, `find.${write.slot}`);
  if (!address.ok) return address;
  if (write.slot === 'reaction:seen') return findSeen(context, write, address.value, signal);
  if (write.slot === 'status' || write.slot === 'labels')
    return findField(context, write, address.value, signal);
  return findComment(context, write, address.value, signal);
}
