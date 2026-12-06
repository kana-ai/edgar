import {
  assigneeOf,
  err,
  fromThrowing,
  marker,
  ok,
  problem,
  type Fetcher,
  type OwedWrite,
  type ProviderError,
  type Result,
  type Secret,
  uuidOf,
} from '@edgar/core';
import { z } from 'zod';
import { graphql } from '../client/graphql';
import { badAnswer, notSent, type Call } from '../client/mapping';
import { errors } from '../error';

/** What the Linear tracker is built from: the API key, the host's fetcher, and the mount's teams, whose first one takes a filed card and a new card that names no team. */
export interface LinearTrackerContext {
  readonly environment: { readonly LINEAR_API_KEY: Secret };
  readonly fetch: Fetcher;
  readonly options?: { readonly teams?: readonly string[] | undefined };
}

/** How far before `queuedAt` a read-back looks, to cover a clock that runs ahead of Linear's. */
export const skewMilliseconds = 300_000;

/** One GraphQL document to send about an owed write. */
export interface Ask {
  readonly query: string;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly operation: string;
  readonly read: boolean;
}

const commentsQuery = `query Find($id: String!, $since: DateTimeOrDuration!, $comment: ID!, $marker: String!) {
  issue(id: $id) {
    comments(first: 10, filter: { createdAt: { gte: $since }, or: [{ id: { eq: $comment } }, { body: { contains: $marker }, user: { isMe: { eq: true } } }] }) {
      nodes { id body user { isMe } }
    }
  }
}`;

const statusQuery = `query Status($id: String!) { issue(id: $id) { state { name } } }`;

/** Reads who a card is assigned to now, and the API key's own user. */
export const assigneeQuery = `query Assignee($id: String!) {
  viewer { id }
  issue(id: $id) { assignee { id email } }
}`;

const labelsQuery = `query Labels($id: String!) { issue(id: $id) { labels(first: 100) { nodes { name } } } }`;

const seenQuery = `query Seen($id: String!) {
  viewer { id }
  issue(id: $id) { reactions { id emoji user { id } } }
}`;

const Comments = z.object({
  issue: z.object({
    comments: z.object({
      nodes: z
        .array(
          z.object({
            id: z.string().max(100),
            body: z.string().max(1_048_576),
            user: z.object({ isMe: z.boolean() }).nullable(),
          }),
        )
        .max(10),
    }),
  }),
});

const Status = z.object({ issue: z.object({ state: z.object({ name: z.string().max(200) }) }) });

const Labels = z.object({
  issue: z.object({
    labels: z.object({ nodes: z.array(z.object({ name: z.string().max(200) })).max(100) }),
  }),
});

const Seen = z.object({
  viewer: z.object({ id: z.string().max(100) }),
  issue: z.object({
    reactions: z
      .array(
        z.object({
          id: z.string().max(100),
          emoji: z.string().max(100),
          user: z.object({ id: z.string().max(100) }).nullable(),
        }),
      )
      .max(10_000),
  }),
});

/** Who a card is assigned to now, and the API key's own user. */
export const Assignee = z.object({
  viewer: z.object({ id: z.string().max(100) }),
  issue: z.object({
    assignee: z.object({ id: z.string().max(100), email: z.string().max(320) }).nullable(),
  }),
});

const DesiredLabels = z.array(z.string().min(1).max(200)).max(50);

const DesiredMove = z.strictObject({
  state: z.string().min(1).max(200),
  ahead: z.array(z.string().min(1).max(200)).max(10),
  behind: z.array(z.string().min(1).max(200)).max(10).default([]),
  stage: z.string().min(1).max(20).optional(),
  assignee: z.string().min(1).max(400).exactOptional(),
});

/** The state a `status` write moves the card to, the states it leaves a card in, which come after it, the states it moves a card on from, which come before it, and who the card goes to in the same write, as an assignee write names them, when the move hands it over. */
export interface StatusMove {
  readonly state: string;
  readonly ahead: readonly string[];
  readonly behind: readonly string[];
  readonly assignee?: string;
}

/**
 * Derives the record id Linear stores a comment or reaction under, so a second create with it is refused.
 * @param operation The owed write's operation id.
 * @returns A version 4 UUID, the same for the same operation id.
 */
export function recordId(operation: string): string {
  return uuidOf(operation);
}

/**
 * Sends one GraphQL document about an owed write, once.
 * @param context The key and the fetcher.
 * @param write The owed write, whose target names the card.
 * @param request The document, its variables, the operation and whether it only reads.
 * @param signal Cancels the call.
 * @returns The answer's data, or the classified failure.
 */
export function ask(
  context: LinearTrackerContext,
  write: OwedWrite,
  request: Ask,
  signal: AbortSignal,
): Promise<Result<unknown, ProviderError>> {
  return graphql(
    {
      ...request,
      target: write.target,
      fetch: context.fetch,
      token: context.environment.LINEAR_API_KEY,
    },
    signal,
  );
}

/**
 * Parses the label names a `labels` write sets, a JSON array of names.
 * @param write The owed write.
 * @returns The names, or `error_linear_desired_invalid`.
 */
export function labelNames(write: OwedWrite): Result<readonly string[], ProviderError> {
  const json = fromThrowing(
    (): unknown => JSON.parse(write.desired),
    () => undefined,
  );
  const parsed = DesiredLabels.safeParse(json.ok ? json.value : undefined);
  if (parsed.success) return ok(parsed.data);
  const found = problem(errors, 'error_linear_desired_invalid', {
    slot: write.slot,
    target: write.target,
  });
  const call: Call = { operation: 'labels.set', target: write.target, read: false };
  return err(notSent(found, call, parsed.error.issues));
}

/**
 * Reads the move a `status` write makes: a JSON object of `state` and `ahead`, or a bare state name with no state ahead.
 * @param write The owed write.
 * @returns The move.
 */
export function statusMove(write: OwedWrite): StatusMove {
  const json = fromThrowing(
    (): unknown => JSON.parse(write.desired),
    () => undefined,
  );
  const parsed = DesiredMove.safeParse(json.ok ? json.value : undefined);
  return parsed.success ? parsed.data : { state: write.desired, ahead: [], behind: [] };
}

/**
 * Sends one read-back query and parses its answer.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param query The query and its variables.
 * @param signal Cancels the call.
 * @returns The parsed data, or the classified failure.
 */
async function readWith<T>(
  context: LinearTrackerContext,
  write: OwedWrite,
  query: {
    readonly query: string;
    readonly variables: Readonly<Record<string, unknown>>;
    readonly schema: z.ZodType<T>;
  },
  signal: AbortSignal,
): Promise<Result<T, ProviderError>> {
  const operation = `find.${write.slot}`;
  const data = await ask(
    context,
    write,
    { query: query.query, variables: query.variables, operation, read: true },
    signal,
  );
  if (!data.ok) return data;
  const parsed = query.schema.safeParse(data.value);
  if (parsed.success) return ok(parsed.data);
  return err(badAnswer({ operation, target: write.target, read: true }, parsed.error.issues));
}

/**
 * Reads back a comment: present when a comment since the write was queued has its record id, or carries its marker and was written by the key's own user; Linear lists a thread's replies among the issue's comments, so a reply is read back the same way.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param signal Cancels the call.
 * @returns Present or absent, or the failure.
 */
async function findComment(
  context: LinearTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<'present' | 'absent', ProviderError>> {
  const id = recordId(write.operationId);
  const tag = marker(write.operationId);
  const since = new Date(write.queuedAt.getTime() - skewMilliseconds).toISOString();
  const variables = { id: write.target, since, comment: id, marker: tag };
  const found = await readWith(
    context,
    write,
    { query: commentsQuery, variables, schema: Comments },
    signal,
  );
  if (!found.ok) return found;
  const nodes = found.value.issue.comments.nodes;
  const ours = nodes.some(
    (node) => node.id === id || (node.user?.isMe === true && node.body.includes(tag)),
  );
  return ok(ours ? 'present' : 'absent');
}

/**
 * Reads back a status, labels or "seen" write by comparing the field with the desired value; a status that also hands the card over is present only once the card's assignee is the one it names too, so a lost assignee change is written again.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param signal Cancels the call.
 * @returns Present when the field already holds the desired value, or the failure.
 */
async function findField(
  context: LinearTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<'present' | 'absent', ProviderError>> {
  const variables = { id: write.target };
  if (write.slot === 'status') {
    const found = await readWith(
      context,
      write,
      { query: statusQuery, variables, schema: Status },
      signal,
    );
    if (!found.ok) return found;
    const move = statusMove(write);
    const same = found.value.issue.state.name.toLowerCase() === move.state.toLowerCase();
    if (!same || move.assignee === undefined) return ok(same ? 'present' : 'absent');
    return findAssignee(context, { ...write, desired: move.assignee }, signal);
  }
  if (write.slot === 'labels') {
    const wanted = labelNames(write);
    if (!wanted.ok) return wanted;
    const found = await readWith(
      context,
      write,
      { query: labelsQuery, variables, schema: Labels },
      signal,
    );
    if (!found.ok) return found;
    const have = new Set(found.value.issue.labels.nodes.map((label) => label.name));
    const same =
      have.size === new Set(wanted.value).size && wanted.value.every((name) => have.has(name));
    return ok(same ? 'present' : 'absent');
  }
  const found = await readWith(
    context,
    write,
    { query: seenQuery, variables, schema: Seen },
    signal,
  );
  if (!found.ok) return found;
  const id = recordId(write.operationId);
  const viewer = found.value.viewer.id;
  const seen = found.value.issue.reactions.some(
    (reaction) => reaction.id === id || (reaction.emoji === 'eyes' && reaction.user?.id === viewer),
  );
  return ok(seen ? 'present' : 'absent');
}

/**
 * Reads back an assignee write: present when the card is assigned to whom it names, the API key's own user, the member by their email, or nobody; a hand back is present once the card is Edgar's or no longer with the member it was handed to.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param signal Cancels the call.
 * @returns Present or absent, or the failure.
 */
async function findAssignee(
  context: LinearTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<'present' | 'absent', ProviderError>> {
  const variables = { id: write.target };
  const found = await readWith(
    context,
    write,
    { query: assigneeQuery, variables, schema: Assignee },
    signal,
  );
  if (!found.ok) return found;
  const now = found.value.issue.assignee;
  const wanted = assigneeOf(write.desired);
  const edgar = now?.id === found.value.viewer.id;
  const holds = (email: string) => now?.email.toLowerCase() === email.toLowerCase();
  const held =
    wanted?.kind === 'self'
      ? edgar
      : wanted?.kind === 'person'
        ? holds(wanted.email)
        : wanted?.kind === 'back'
          ? edgar || !holds(wanted.email)
          : now === null;
  return ok(held ? 'present' : 'absent');
}

/**
 * Reads back an owed write whose answer was lost.
 * @param context The key and the fetcher.
 * @param write The owed write.
 * @param signal Cancels the call.
 * @returns Present when Linear already holds the write, absent when it does not, or the failure.
 */
export function readBack(
  context: LinearTrackerContext,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<'present' | 'absent', ProviderError>> {
  if (write.slot === 'assignee') return findAssignee(context, write, signal);
  return write.slot.startsWith('comment:')
    ? findComment(context, write, signal)
    : findField(context, write, signal);
}
