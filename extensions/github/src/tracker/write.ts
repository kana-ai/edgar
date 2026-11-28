import {
  err,
  marker,
  ok,
  problem,
  type OwedWrite,
  type ProviderError,
  type Result,
  type Tracker,
} from '@edgar/core';
import { z } from 'zod';
import { notSent } from '../client/mapping';
import { issueAddress, type IssueAddress } from '../client/rest';
import { errors } from '../error';
import { labelNames, readBack, send, type GithubTrackerContext } from './find';

type Written = Result<{ readonly remoteId: string }, ProviderError>;

const Created = z.object({ id: z.int() });

const Updated = z.object({ number: z.int() });

const Labelled = z.array(z.object({ name: z.string().max(200) })).max(100);

const DesiredState = z.enum(['open', 'closed']);

/** A GitHub comment id, the only kind a reply's quote line links to. */
const commentNumber = /^[1-9][0-9]{0,19}$/;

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
 * Closes or reopens the issue.
 * @param context The token and the fetcher.
 * @param write The owed write; `desired` is open or closed.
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
  const state = DesiredState.safeParse(write.desired);
  if (!state.success) {
    const found = problem(errors, 'error_github_desired_invalid', {
      slot: write.slot,
      target: write.target,
    });
    return err(notSent(found, { operation: 'issues.update', target: write.target, read: false }));
  }
  const body = { state: state.data };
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
 * Delivers one owed write once; a create is never retried here.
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
  const address = issueAddress(write.target, `write.${write.slot}`);
  if (!address.ok) return address;
  if (write.slot === 'status') return setStatus(context, write, address.value, signal);
  if (write.slot === 'labels') return setLabels(context, write, address.value, signal);
  if (write.slot === 'reaction:seen') return react(context, write, address.value, signal);
  return comment(context, write, address.value, signal);
}

/**
 * Builds the GitHub tracker: comments, open or closed, labels and the "seen" reaction, each read back on a lost answer.
 * @param context The token and the host's fetcher.
 * @returns The tracker.
 */
export function githubTracker(context: GithubTrackerContext): Tracker {
  return {
    write: (write, signal) => deliver(context, write, signal),
    find: (write, signal) => readBack(context, write, signal),
  };
}
