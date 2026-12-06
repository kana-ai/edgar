import {
  assigneeOf,
  err,
  marker,
  ok,
  problem,
  type AssigneeWrite,
  type OwedWrite,
  type ProviderError,
  type Result,
  type Tracker,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer, notSent } from '../client/mapping';
import { errors } from '../error';
import { fileCard, listIncidents } from './file';
import { findGroup, setGroup } from './group';
import {
  ask,
  labelNames,
  readBack,
  recordId,
  statusMove,
  type Ask,
  type LinearTrackerContext,
} from './find';

type Written = Result<{ readonly remoteId: string }, ProviderError>;

const commentMutation = `mutation Comment($input: CommentCreateInput!) {
  commentCreate(input: $input) { success comment { id } }
}`;

const reactionMutation = `mutation React($input: ReactionCreateInput!) {
  reactionCreate(input: $input) { success reaction { id } }
}`;

const viewerQuery = `query Viewer { viewer { id } }`;

const memberQuery = `query Member($email: String!) {
  users(first: 2, filter: { email: { eqIgnoreCase: $email }, active: { eq: true } }) { nodes { id } }
}`;

const updateMutation = `mutation Update($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) { success }
}`;

const statesQuery = `query States($id: String!, $name: String!) {
  issue(id: $id) {
    state { name type }
    team { states(first: 2, filter: { name: { eqIgnoreCase: $name } }) { nodes { id } } }
  }
}`;

const labelsQuery = `query Labels($id: String!, $names: [String!]!) {
  issue(id: $id) { team { labels(first: 100, filter: { name: { in: $names } }) { nodes { id name } } } }
  issueLabels(first: 100, filter: { name: { in: $names }, team: { null: true } }) { nodes { id name } }
}`;

const Created = z.object({
  commentCreate: z.object({
    success: z.literal(true),
    comment: z.object({ id: z.string().max(100) }),
  }),
});

const Reacted = z.object({
  reactionCreate: z.object({
    success: z.literal(true),
    reaction: z.object({ id: z.string().max(100) }),
  }),
});

const Updated = z.object({ issueUpdate: z.object({ success: z.literal(true) }) });

const Viewer = z.object({ viewer: z.object({ id: z.string().min(1).max(100) }) });

const Nodes = z.object({ nodes: z.array(z.object({ id: z.string().max(100) })).max(2) });

const Members = z.object({ users: Nodes });

const States = z.object({
  issue: z.object({
    state: z.object({ name: z.string().max(200), type: z.string().max(50) }),
    team: z.object({ states: Nodes }),
  }),
});

/** The state types of a card a person finished, dropped or marked a duplicate, which Edgar never moves unless the state is one of its own earlier columns. */
const settled: ReadonlySet<string> = new Set(['completed', 'canceled', 'duplicate']);

const Named = z.object({
  nodes: z.array(z.object({ id: z.string().max(100), name: z.string().max(200) })).max(100),
});

const LabelIds = z.object({
  issue: z.object({ team: z.object({ labels: Named }) }),
  issueLabels: Named,
});

/**
 * Sends one document about a write and parses its answer.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param request The document, the operation and the answer's schema.
 * @param signal Cancels the call.
 * @returns The parsed data, or the classified failure.
 */
async function send<T>(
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
 * Posts a comment once, under a record id derived from the operation id, ending with the marker; a reply goes under the comment it answers, as a thread.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param signal Cancels the call.
 * @returns The comment id, or the failure.
 */
async function comment(
  context: LinearTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Written> {
  const input = {
    id: recordId(write.operationId),
    issueId: write.target,
    body: `${write.desired}\n\n${marker(write.operationId)}`,
    ...(write.parentId === undefined ? {} : { parentId: write.parentId }),
  };
  const operation = 'comment.create';
  const query = commentMutation;
  const created = await send(
    context,
    write,
    { query, variables: { input }, operation, read: false, schema: Created },
    signal,
  );
  return created.ok ? ok({ remoteId: created.value.commentCreate.comment.id }) : created;
}

/**
 * Adds the "eyes" reaction once, under a record id derived from the operation id.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param signal Cancels the call.
 * @returns The reaction id, or the failure.
 */
async function react(
  context: LinearTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Written> {
  const input = { id: recordId(write.operationId), issueId: write.target, emoji: 'eyes' };
  const operation = 'reaction.create';
  const query = reactionMutation;
  const created = await send(
    context,
    write,
    { query, variables: { input }, operation, read: false, schema: Reacted },
    signal,
  );
  return created.ok ? ok({ remoteId: created.value.reactionCreate.reaction.id }) : created;
}

/**
 * Updates the card's fields once.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param input The fields to set.
 * @param signal Cancels the call.
 * @returns The card id, or the failure.
 */
async function update(
  context: LinearTrackerContext,
  write: OwedWrite,
  input: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<Written> {
  const variables = { id: write.target, input };
  const operation = 'issue.update';
  const updated = await send(
    context,
    write,
    { query: updateMutation, variables, operation, read: false, schema: Updated },
    signal,
  );
  return updated.ok ? ok({ remoteId: write.target }) : updated;
}

/**
 * Moves the card forward to the team's state with the desired name, after reading where it is: a card a person completed, canceled or marked a duplicate, unless its state is one of the move's earlier columns, a card already in that state, or one in a state ahead of it stays where it is, and the write succeeds without a change.
 * @param context The key and the fetcher.
 * @param write The owed write; `desired` is the state name, or a JSON object of `state` and the `ahead` and `behind` names.
 * @param signal Cancels the call.
 * @returns The card id, or the failure; an unknown name is `error_linear_state_unknown`.
 */
async function setStatus(
  context: LinearTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Written> {
  const move = statusMove(write);
  const variables = { id: write.target, name: move.state };
  const found = await send(
    context,
    write,
    { query: statesQuery, variables, operation: 'states.list', read: true, schema: States },
    signal,
  );
  if (!found.ok) return found;
  const { state: now, team } = found.value.issue;
  const named = (names: readonly string[]) =>
    names.some((name) => name.toLowerCase() === now.name.toLowerCase());
  const closed = settled.has(now.type) && !named(move.behind);
  if (closed || named([move.state, ...move.ahead])) return ok({ remoteId: write.target });
  const state = team.states.nodes[0];
  if (state !== undefined) return update(context, write, { stateId: state.id }, signal);
  const missing = problem(errors, 'error_linear_state_unknown', {
    target: write.target,
    state: move.state,
  });
  return err(notSent(missing, { operation: 'issue.update', target: write.target, read: false }));
}

/**
 * Sets the card's labels to exactly the desired names, from its team's labels and the workspace's.
 * @param context The key and the fetcher.
 * @param write The owed write; `desired` is a JSON array of label names.
 * @param signal Cancels the call.
 * @returns The card id, or the failure; an unknown name is `error_linear_label_unknown`.
 */
async function setLabels(
  context: LinearTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Written> {
  const names = labelNames(write);
  if (!names.ok) return names;
  const variables = { id: write.target, names: names.value };
  const found = await send(
    context,
    write,
    { query: labelsQuery, variables, operation: 'labels.list', read: true, schema: LabelIds },
    signal,
  );
  if (!found.ok) return found;
  const known = [...found.value.issue.team.labels.nodes, ...found.value.issueLabels.nodes];
  const ids = new Map(known.map((label) => [label.name, label.id]));
  const missing = names.value.find((name) => !ids.has(name));
  if (missing !== undefined) {
    const unknown = problem(errors, 'error_linear_label_unknown', {
      label: missing,
      target: write.target,
    });
    return err(notSent(unknown, { operation: 'issue.update', target: write.target, read: false }));
  }
  return update(
    context,
    write,
    { labelIds: names.value.map((name) => ids.get(name) ?? name) },
    signal,
  );
}

/**
 * Reads the Linear user an assignee write names: the API key's own user, or the one active user whose email is the member's; a member with no Linear account, or an address two users share, names nobody.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param assignee Edgar or a member.
 * @param signal Cancels the call.
 * @returns The user's id, undefined when the member has no account, or the failure.
 */
async function userOf(
  context: LinearTrackerContext,
  write: OwedWrite,
  assignee: Exclude<AssigneeWrite, { readonly kind: 'nobody' }>,
  signal: AbortSignal,
): Promise<Result<string | undefined, ProviderError>> {
  if (assignee.kind === 'self') {
    const request = { query: viewerQuery, variables: {}, schema: Viewer };
    const viewer = await send(
      context,
      write,
      { ...request, operation: 'viewer.read', read: true },
      signal,
    );
    return viewer.ok ? ok(viewer.value.viewer.id) : viewer;
  }
  const request = { query: memberQuery, variables: { email: assignee.email }, schema: Members };
  const found = await send(
    context,
    write,
    { ...request, operation: 'users.find', read: true },
    signal,
  );
  if (!found.ok) return found;
  const [user, other] = found.value.users.nodes;
  return ok(other === undefined ? user?.id : undefined);
}

/**
 * Assigns the card to the API key's own user, to the member a run waits on, by their Linear user, or to nobody; a member with no Linear account leaves the card as it is, and the write succeeds without a change.
 * @param context The key and the fetcher.
 * @param write The owed write; `desired` is "self", "none" or "person:" and the member's email.
 * @param signal Cancels the call.
 * @returns The card id, or the failure; any other desired value is `error_linear_desired_invalid`.
 */
async function assign(
  context: LinearTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Written> {
  const assignee = assigneeOf(write.desired);
  if (assignee === undefined) {
    const found = problem(errors, 'error_linear_desired_invalid', {
      slot: write.slot,
      target: write.target,
    });
    return err(notSent(found, { operation: 'issue.update', target: write.target, read: false }));
  }
  if (assignee.kind === 'nobody') return update(context, write, { assigneeId: null }, signal);
  const user = await userOf(context, write, assignee, signal);
  if (!user.ok) return user;
  if (user.value === undefined) return ok({ remoteId: write.target });
  return update(context, write, { assigneeId: user.value }, signal);
}

/**
 * Delivers one owed write once; a create is never retried here.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param signal Cancels the call.
 * @returns The id of what was written, or the failure.
 */
function deliver(
  context: LinearTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Written> {
  if (write.slot === 'status') return setStatus(context, write, signal);
  if (write.slot === 'labels') return setLabels(context, write, signal);
  if (write.slot.startsWith('labels:')) return setGroup(context, write, signal);
  if (write.slot === 'reaction:seen') return react(context, write, signal);
  if (write.slot === 'assignee') return assign(context, write, signal);
  return comment(context, write, signal);
}

/**
 * Builds the Linear tracker: comments, status, labels, groups of Edgar's own labels, the "seen" reaction and the assignee, Edgar, a member a run waits on or nobody, each read back on a lost answer, cards filed once per key, and the open cards of a label listed.
 * @param context The API key and the host's fetcher.
 * @returns The tracker.
 */
export function linearTracker(context: LinearTrackerContext): Tracker {
  return {
    write: (write, signal) => deliver(context, write, signal),
    file: (card, signal) => fileCard(context, card, signal),
    find: (write, signal) =>
      write.slot.startsWith('labels:')
        ? findGroup(context, write, signal)
        : readBack(context, write, signal),
    incidents: (query, signal) => listIncidents(context, query, signal),
  };
}
