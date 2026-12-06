import {
  err,
  marker,
  ok,
  problem,
  type OwedWrite,
  type ProviderError,
  type RepositoryName,
  type Result,
  type Tracker,
} from '@edgar/core';
import { z } from 'zod';
import { notSent } from '../client/mapping';
import { issueAddress, type IssueAddress } from '../client/rest';
import { errors } from '../error';
import { replyNote } from '../forge/reviews';
import { findGroup, setGroup } from './group';
import {
  Issue,
  issueMove,
  labelNames,
  readBack,
  send,
  statusMove,
  type GithubTrackerContext,
  type StatusMove,
} from './find';

type Written = Result<{ readonly remoteId: string }, ProviderError>;

const Created = z.object({ id: z.int() });

const Updated = z.object({ number: z.int() });

const Labelled = z.array(z.object({ name: z.string().max(200) })).max(100);

const DesiredState = z.enum(['open', 'closed']);

/** A GitHub comment id, the only kind a reply's quote line links to. */
const commentNumber = /^[1-9][0-9]{0,19}$/;

/** A reply in a line comment's thread, as the pulls feeder names it: `reply:` and the comment's id. */
const threadReplyId = /^reply:([1-9][0-9]{0,19})$/;

/** A line comment of a pull request, with the first comment of its thread when it is a reply. */
const LineComment = z.object({ id: z.int().min(1), in_reply_to_id: z.int().min(1).optional() });

/**
 * Opens a reply with a quote line linking the comment it answers, since GitHub issue comments have no threads; a parent that is not a GitHub comment id gets no line.
 * shortcut: the line links the comment and names nobody, since the write carries only the parent's id; quote its author when OwedWrite carries one.
 * @param write The owed write.
 * @param address The issue.
 * @returns The comment's text, without the marker.
 */
function replyText(write: OwedWrite, address: IssueAddress): string {
  if (write.parentId === undefined || !commentNumber.test(write.parentId)) return write.desired;
  const link = `https://github.com/${address.repo}/issues/${address.number}#issuecomment-${write.parentId}`;
  return `> Replying to ${link}\n\n${write.desired}`;
}

/**
 * Replies in the thread of the line comment a reply was written in, once per operation: GitHub threads only under a thread's first comment, so the asked comment is read for it first.
 * @param context The token and the fetcher.
 * @param write The owed write.
 * @param address The pull request, by its issue address.
 * @param asked The id of the line comment the question was written in.
 * @param signal Cancels the calls.
 * @returns The reply's id, or the failure.
 */
async function threadComment(
  context: GithubTrackerContext,
  write: OwedWrite,
  address: IssueAddress,
  asked: string,
  signal: AbortSignal,
): Promise<Written> {
  const [owner = '', name = ''] = address.repo.split('/');
  const repository: RepositoryName = `${owner}/${name}`;
  const path = `/repos/${repository}/pulls/comments/${asked}`;
  const read = { path, operation: 'pulls.comments.get' };
  const found = await send(context, write, { method: 'GET', ...read }, LineComment, signal);
  if (!found.ok) return found;
  const note = String(found.value.in_reply_to_id ?? found.value.id);
  const reply = { repository, pull: address.number, note, body: write.desired };
  const sent = await replyNote(context, { ...reply, operationId: write.operationId }, signal);
  return sent.ok ? ok({ remoteId: sent.value.id }) : sent;
}

/**
 * Posts a comment once, ending with the marker; a reply opens with a quote line linking the comment it answers.
 * @param context The token and the fetcher.
 * @param write The owed write.
 * @param address The issue.
 * @param signal Cancels the call.
 * @returns The comment id, or the failure.
 */
async function comment(
  context: GithubTrackerContext,
  write: OwedWrite,
  address: IssueAddress,
  signal: AbortSignal,
): Promise<Written> {
  const asked = threadReplyId.exec(write.parentId ?? '')?.[1];
  if (asked !== undefined) return threadComment(context, write, address, asked, signal);
  const body = { body: `${replyText(write, address)}\n\n${marker(write.operationId)}` };
  const path = `${address.path}/comments`;
  const created = await send(
    context,
    write,
    { method: 'POST', path, body, operation: 'comments.create' },
    Created,
    signal,
  );
  return created.ok ? ok({ remoteId: String(created.value.id) }) : created;
}

/**
 * Adds the "eyes" reaction; GitHub answers with the existing one when it is already there.
 * @param context The token and the fetcher.
 * @param write The owed write.
 * @param address The issue.
 * @param signal Cancels the call.
 * @returns The reaction id, or the failure.
 */
async function react(
  context: GithubTrackerContext,
  write: OwedWrite,
  address: IssueAddress,
  signal: AbortSignal,
): Promise<Written> {
  const path = `${address.path}/reactions`;
  const created = await send(
    context,
    write,
    { method: 'POST', path, body: { content: 'eyes' }, operation: 'reactions.create' },
    Created,
    signal,
  );
  return created.ok ? ok({ remoteId: String(created.value.id) }) : created;
}

/**
 * Updates the issue's fields once.
 * @param context The token and the fetcher.
 * @param write The owed write.
 * @param address The issue.
 * @param body The fields to set.
 * @param signal Cancels the call.
 * @returns The issue, or the failure.
 */
async function update(
  context: GithubTrackerContext,
  write: OwedWrite,
  address: IssueAddress,
  body: Readonly<Record<string, string>>,
  signal: AbortSignal,
): Promise<Written> {
  const updated = await send(
    context,
    write,
    { method: 'PATCH', path: address.path, body, operation: 'issues.update' },
    Updated,
    signal,
  );
  return updated.ok ? ok({ remoteId: write.target }) : updated;
}

/**
 * Moves the issue to the label of a stage after reading it, as `issueMove` plans: adds the label, which GitHub creates when the repository does not have it yet, takes off the labels of earlier stages, and closes the issue on done. Each call changes nothing when sent again, so a move cut short is sent again whole.
 * @param context The token and the fetcher.
 * @param write The owed write.
 * @param address The issue.
 * @param move The move.
 * @param signal Cancels the calls.
 * @returns The issue, or the first failure.
 */
async function moveIssue(
  context: GithubTrackerContext,
  write: OwedWrite,
  address: IssueAddress,
  move: StatusMove,
  signal: AbortSignal,
): Promise<Written> {
  const read = { path: address.path, operation: 'issues.get' };
  const issue = await send(context, write, { method: 'GET', ...read }, Issue, signal);
  if (!issue.ok) return issue;
  const planned = issueMove(issue.value, move);
  const path = `${address.path}/labels`;
  if (planned.add.length > 0) {
    const add = { path, body: { labels: planned.add }, operation: 'labels.add' };
    const added = await send(context, write, { method: 'POST', ...add }, Labelled, signal);
    if (!added.ok) return added;
  }
  for (const name of planned.remove) {
    const label = `${path}/${encodeURIComponent(name)}`;
    const remove = { path: label, operation: 'labels.remove' };
    const removed = await send(context, write, { method: 'DELETE', ...remove }, Labelled, signal);
    if (!removed.ok) return removed;
  }
  if (!planned.close) return ok({ remoteId: write.target });
  return update(context, write, address, { state: 'closed', state_reason: 'completed' }, signal);
}

/**
 * Moves the issue through its feeder's `statuses`, or closes or reopens it.
 * @param context The token and the fetcher.
 * @param write The owed write; `desired` is a move, open or closed.
 * @param address The issue.
 * @param signal Cancels the call.
 * @returns The issue, or the failure; another value is `error_github_desired_invalid`.
 */
async function setStatus(
  context: GithubTrackerContext,
  write: OwedWrite,
  address: IssueAddress,
  signal: AbortSignal,
): Promise<Written> {
  const move = statusMove(write);
  if (move !== undefined) return moveIssue(context, write, address, move, signal);
  const state = DesiredState.safeParse(write.desired);
  if (!state.success) {
    const found = problem(errors, 'error_github_desired_invalid', {
      slot: write.slot,
      target: write.target,
    });
    return err(notSent(found, { operation: 'issues.update', target: write.target, read: false }));
  }
  return update(context, write, address, { state: state.data }, signal);
}

/**
 * Sets the issue's labels to exactly the desired names.
 * @param context The token and the fetcher.
 * @param write The owed write; `desired` is a JSON array of label names.
 * @param address The issue.
 * @param signal Cancels the call.
 * @returns The issue, or the failure.
 */
async function setLabels(
  context: GithubTrackerContext,
  write: OwedWrite,
  address: IssueAddress,
  signal: AbortSignal,
): Promise<Written> {
  const names = labelNames(write);
  if (!names.ok) return names;
  const path = `${address.path}/labels`;
  const set = await send(
    context,
    write,
    { method: 'PUT', path, body: { labels: names.value }, operation: 'labels.set' },
    Labelled,
    signal,
  );
  return set.ok ? ok({ remoteId: write.target }) : set;
}

/**
 * Delivers one owed write once; a create is never retried here. An assignee is left as it is, since GitHub links a member by their account id, which the write does not carry, and the write succeeds without a change.
 * @param context The token and the fetcher.
 * @param write The owed write.
 * @param signal Cancels the call.
 * @returns The id of what was written, or the failure.
 */
async function deliver(
  context: GithubTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Written> {
  if (write.slot.startsWith('labels:')) return setGroup(context, write, signal);
  if (write.slot === 'assignee') return ok({ remoteId: write.target });
  const address = issueAddress(write.target, `write.${write.slot}`);
  if (!address.ok) return address;
  if (write.slot === 'status') return setStatus(context, write, address.value, signal);
  if (write.slot === 'labels') return setLabels(context, write, address.value, signal);
  if (write.slot === 'reaction:seen') return react(context, write, address.value, signal);
  return comment(context, write, address.value, signal);
}

/**
 * Declares no key prefix: GitHub names an issue or a pull request owner/name#12, never by a key of its own, so text posted elsewhere has no GitHub key to drop; its links are dropped by the mount's declared hosts instead.
 * @returns No prefix.
 */
async function noKeys(): Promise<Result<readonly string[], ProviderError>> {
  return ok([]);
}

/**
 * Builds the GitHub tracker: comments, the status label of a stage, open or closed, labels, groups of Edgar's own labels and the "seen" reaction, each read back on a lost answer, and no key prefix, since its cards take none.
 * @param context The token and the host's fetcher.
 * @returns The tracker.
 */
export function githubTracker(context: GithubTrackerContext): Tracker {
  return {
    keyPrefixes: noKeys,
    write: (write, signal) => deliver(context, write, signal),
    find: (write, signal) =>
      write.slot.startsWith('labels:')
        ? findGroup(context, write, signal)
        : readBack(context, write, signal),
  };
}
