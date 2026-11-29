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
import { badAnswer, notSent } from '../client/mapping';
import { errors } from '../error';
import { ask, type Ask, type LinearTrackerContext } from './find';

const groupQuery = `query Group($id: String!, $names: [String!]!) {
  issue(id: $id) {
    labels(first: 100) { nodes { id name } }
    team { id labels(first: 100, filter: { name: { in: $names } }) { nodes { id name } } }
  }
  issueLabels(first: 100, filter: { name: { in: $names }, team: { null: true } }) { nodes { id name } }
}`;

const createMutation = `mutation Label($input: IssueLabelCreateInput!) {
  issueLabelCreate(input: $input) { success issueLabel { id } }
}`;

const updateMutation = `mutation Update($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) { success }
}`;

const Named = z.object({
  nodes: z.array(z.object({ id: z.string().max(100), name: z.string().max(200) })).max(100),
});

const Group = z.object({
  issue: z.object({ labels: Named, team: z.object({ id: z.string().max(100), labels: Named }) }),
  issueLabels: Named,
});

const Created = z.object({
  issueLabelCreate: z.object({
    success: z.literal(true),
    issueLabel: z.object({ id: z.string().max(100) }),
  }),
});

const Updated = z.object({ issueUpdate: z.object({ success: z.literal(true) }) });

/**
 * Sends one document about a label group write and parses its answer.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param request The document, the operation and the answer's schema.
 * @param signal Cancels the call.
 * @returns The parsed data, or the classified failure.
 */
async function sent<T>(
  context: LinearTrackerContext,
  write: OwedWrite,
  request: Ask & { readonly schema: z.ZodType<T> },
  signal: AbortSignal,
): Promise<Result<T, ProviderError>> {
  const data = await ask(context, write, request, signal);
  if (!data.ok) return data;
  const parsed = request.schema.safeParse(data.value);
  if (parsed.success) return ok(parsed.data);
  const call = { operation: request.operation, target: write.target, read: request.read };
  return err(badAnswer(call, parsed.error.issues));
}

/**
 * Reads the group a write sets, and the card's labels with the team's and the workspace's labels of the names it puts on.
 * @param context The key and the fetcher.
 * @param write The owed write; `desired` is a label group.
 * @param signal Cancels the call.
 * @returns The group and what Linear holds, or the failure; a value that is no group is `error_linear_desired_invalid`.
 */
async function readGroup(
  context: LinearTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<{ group: LabelGroup; held: z.output<typeof Group> }, ProviderError>> {
  const group = labelGroupOf(write.desired);
  if (group === undefined) {
    const found = problem(errors, 'error_linear_desired_invalid', {
      slot: write.slot,
      target: write.target,
    });
    return err(notSent(found, { operation: 'labels.set', target: write.target, read: false }));
  }
  const variables = { id: write.target, names: group.on };
  const ask = { query: groupQuery, variables, operation: 'labels.list', read: true };
  const held = await sent(context, write, { ...ask, schema: Group }, signal);
  return held.ok ? ok({ group, held: held.value }) : held;
}

/**
 * Finds the id of a label to put on, the team's own before the workspace's, or creates it on the card's team, so a fresh workspace needs no setup.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param held What Linear holds.
 * @param name The label's name.
 * @param signal Cancels the call.
 * @returns The label id, or the failure.
 */
async function labelId(
  context: LinearTrackerContext,
  write: OwedWrite,
  held: z.output<typeof Group>,
  name: string,
  signal: AbortSignal,
): Promise<Result<string, ProviderError>> {
  const known = [...held.issue.team.labels.nodes, ...held.issueLabels.nodes];
  const found = known.find((label) => label.name === name);
  if (found !== undefined) return ok(found.id);
  const variables = { input: { teamId: held.issue.team.id, name } };
  const ask = { query: createMutation, variables, operation: 'labels.create', read: false };
  const created = await sent(context, write, { ...ask, schema: Created }, signal);
  return created.ok ? ok(created.value.issueLabelCreate.issueLabel.id) : created;
}

/**
 * Sets one group of Edgar's labels on the card: puts on the group's labels it should wear, creating one its team lacks, and takes off the group's others, in one update that names only those labels, so the card's other labels and another group's write are never touched; a card that already says the right thing gets no update.
 * shortcut: a team that refuses label writes fails each write; remember the refusal for a while, as earlier versions did, if a team ever does.
 * @param context The key and the fetcher.
 * @param write The owed write; `desired` is a label group.
 * @param signal Cancels the calls.
 * @returns The card id, or the first failure.
 */
export async function setGroup(
  context: LinearTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<{ readonly remoteId: string }, ProviderError>> {
  const read = await readGroup(context, write, signal);
  if (!read.ok) return read;
  const { group, held } = read.value;
  const worn = held.issue.labels.nodes;
  const change = groupChange(
    group,
    worn.map((label) => label.name),
  );
  if (change.add.length === 0 && change.remove.length === 0) return ok({ remoteId: write.target });
  const addedLabelIds: string[] = [];
  for (const name of change.add) {
    const id = await labelId(context, write, held, name, signal);
    if (!id.ok) return id;
    addedLabelIds.push(id.value);
  }
  const removedLabelIds = worn
    .filter((label) => change.remove.includes(label.name))
    .map((label) => label.id);
  const variables = { id: write.target, input: { addedLabelIds, removedLabelIds } };
  const ask = { query: updateMutation, variables, operation: 'issue.update', read: false };
  const updated = await sent(context, write, { ...ask, schema: Updated }, signal);
  return updated.ok ? ok({ remoteId: write.target }) : updated;
}

/**
 * Reads back a label group write: present when the card wears the group's labels it should and none of its others.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param signal Cancels the call.
 * @returns Present or absent, or the failure.
 */
export async function findGroup(
  context: LinearTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<'present' | 'absent', ProviderError>> {
  const read = await readGroup(context, write, signal);
  if (!read.ok) return read;
  const change = groupChange(
    read.value.group,
    read.value.held.issue.labels.nodes.map((label) => label.name),
  );
  return ok(change.add.length === 0 && change.remove.length === 0 ? 'present' : 'absent');
}
