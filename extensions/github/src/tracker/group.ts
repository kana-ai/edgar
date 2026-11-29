import {
  err,
  groupChange,
  labelGroupOf,
  ok,
  problem,
  type LabelGroup,
  type OwedWrite,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { notSent } from '../client/mapping';
import { issueAddress, type IssueAddress } from '../client/rest';
import { errors } from '../error';
import { Issue, send, type GithubTrackerContext } from './find';

const Labelled = z.array(z.object({ name: z.string().max(200) })).max(100);

/**
 * Reads the group a write sets and the issue's labels.
 * @param context The token and the fetcher.
 * @param write The owed write; `desired` is a label group.
 * @param signal Cancels the call.
 * @returns The group, the issue and the change to make, or the failure; a value that is no group is `error_github_desired_invalid`.
 */
async function readGroup(
  context: GithubTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<
  Result<
    {
      readonly address: IssueAddress;
      readonly change: ReturnType<typeof groupChange>;
    },
    ProviderError
  >
> {
  const address = issueAddress(write.target, `write.${write.slot}`);
  if (!address.ok) return address;
  const group: LabelGroup | undefined = labelGroupOf(write.desired);
  if (group === undefined) {
    const found = problem(errors, 'error_github_desired_invalid', {
      slot: write.slot,
      target: write.target,
    });
    return err(notSent(found, { operation: 'labels.set', target: write.target, read: false }));
  }
  const read = { path: address.value.path, operation: 'issues.get' };
  const issue = await send(context, write, { method: 'GET', ...read }, Issue, signal);
  if (!issue.ok) return issue;
  const worn = issue.value.labels.map((label) => label.name);
  return ok({ address: address.value, change: groupChange(group, worn) });
}

/**
 * Sets one group of Edgar's labels on the issue: adds the group's labels it should wear, which GitHub creates when the repository lacks them, and takes off the group's others, so the issue's other labels are never touched; each call changes nothing when sent again.
 * @param context The token and the fetcher.
 * @param write The owed write; `desired` is a label group.
 * @param signal Cancels the calls.
 * @returns The issue, or the first failure.
 */
export async function setGroup(
  context: GithubTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<{ readonly remoteId: string }, ProviderError>> {
  const read = await readGroup(context, write, signal);
  if (!read.ok) return read;
  const { address, change } = read.value;
  const path = `${address.path}/labels`;
  if (change.add.length > 0) {
    const add = { path, body: { labels: change.add }, operation: 'labels.add' };
    const added = await send(context, write, { method: 'POST', ...add }, Labelled, signal);
    if (!added.ok) return added;
  }
  for (const name of change.remove) {
    const remove = { path: `${path}/${encodeURIComponent(name)}`, operation: 'labels.remove' };
    const removed = await send(context, write, { method: 'DELETE', ...remove }, Labelled, signal);
    if (!removed.ok) return removed;
  }
  return ok({ remoteId: write.target });
}

/**
 * Reads back a label group write: present when the issue wears the group's labels it should and none of its others.
 * @param context The token and the fetcher.
 * @param write The owed write.
 * @param signal Cancels the call.
 * @returns Present or absent, or the failure.
 */
export async function findGroup(
  context: GithubTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<'present' | 'absent', ProviderError>> {
  const read = await readGroup(context, write, signal);
  if (!read.ok) return read;
  const { change } = read.value;
  return ok(change.add.length === 0 && change.remove.length === 0 ? 'present' : 'absent');
}
