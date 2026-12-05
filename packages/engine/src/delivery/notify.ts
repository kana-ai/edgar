import {
  err,
  healthStates,
  ok,
  problem,
  type CallFailure,
  type HealthState,
  type Notice,
  type NoticeContext,
  type NoticeDelivery,
  type NoticePerson,
  type NoticeRecipient,
  type Notifier,
  type QuestionUpdate,
  type Result,
  type RunId,
  type StepId,
} from '@edgar/core';
import { read, transaction, type Database, type DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { deliveryRetryPolicy } from '../budget/budget';
import { errors } from '../error';
import { filedNotice } from '../feeds/mirror';
import { enqueue, type OutboxMessage, type OutboxSent } from './outbox';
import { outward } from './owe';
import { askerOf, routeOf } from './people';

/** The outbox subscriber that posts notices for people through the first notifier mount, whose threads carry a question's updates. */
export const notifierSubscriber = 'notifier';

/**
 * The outbox subscriber of a notifier mount after the first: it gets a copy of each notice but a question's updates, with its own attempts.
 * @param mountId The mount's id.
 * @returns The subscriber, as notifier:<mount id>.
 */
export function extraNotifierSubscriber(mountId: string): string {
  return `${notifierSubscriber}:${mountId}`;
}

/** A notice as a run queues it; an update names its question by the question's dedupe key, and an ask the question it follows, since only the question's post learns the thread. A held update is a question asked again that the ask of its wait says, so it is never posted on its own. */
export type QueuedNotice =
  | Extract<
      Notice,
      {
        readonly kind: 'pulls_ready' | 'review_done' | 'question' | 'declined' | 'ended' | 'health';
      }
    >
  | {
      readonly kind: 'question_update';
      readonly question: string;
      readonly update: QuestionUpdate;
      readonly context?: NoticeContext;
      readonly held?: true;
    }
  | (Omit<Extract<Notice, { readonly kind: 'ask' }>, 'thread'> & { readonly follows: string });

/** A question a run asks a person. */
export type AskedNotice = Extract<QueuedNotice, { readonly kind: 'question' }>;

/** Builds the link to a run's page in the web console, or undefined when the console's address is unknown. */
export type RunPage = (run: RunId) => string | undefined;

/**
 * Keeps a parsed value as it is, so an optional field comes out as a key that may hold undefined.
 * @param value The parsed value.
 * @returns The same value.
 */
function same<T>(value: T): T {
  return value;
}

const card = z.strictObject({
  id: z.string().optional().transform(same),
  url: z.string().optional().transform(same),
  title: z.string(),
  source: z.string().optional().transform(same),
});
const person = z.strictObject({ name: z.string(), email: z.string().optional().transform(same) });
const pull = z.strictObject({
  repository: z.templateLiteral([z.string(), '/', z.string()]),
  number: z.int(),
  url: z.string(),
  title: z.string(),
});
const risk = z.strictObject({
  level: z.enum(['low', 'moderate', 'high']).optional().transform(same),
  reasons: z.array(z.string()),
  notices: z.array(z.string()),
});
const context = z
  .strictObject({ run: z.string().exactOptional(), pulls: z.array(pull).exactOptional() })
  .exactOptional();
const brief = z.string().optional().transform(same);
const announced = {
  card: card.optional().transform(same),
  summary: z.string(),
  behalf: person.optional().transform(same),
  pulls: z.array(pull),
  risk: risk.optional().transform(same),
};
const update = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('asked_again'),
    question: z.string(),
    brief,
    by: person.optional().transform(same),
  }),
  z.strictObject({
    kind: z.literal('answered'),
    by: person,
    answer: z.string().max(400).optional().transform(same),
  }),
  z.strictObject({ kind: z.literal('taken'), by: person }),
  z.strictObject({
    kind: z.literal('ended'),
    outcome: z.enum(['closed', 'cancelled', 'duplicate', 'deleted', 'failed', 'timed_out']),
    said: z.string().optional().transform(same),
    link: z.string().optional().transform(same),
    brief,
  }),
]);
const queuedNotice: z.ZodType<QueuedNotice> = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('pulls_ready'),
    change: z
      .enum(['bug_fix', 'improvement', 'security_fix', 'performance_fix'])
      .optional()
      .transform(same),
    source: z.string().optional().transform(same),
    ...announced,
    context,
  }),
  z.strictObject({ kind: z.literal('review_done'), ...announced, context }),
  z.strictObject({ kind: z.literal('question'), card, question: z.string(), brief, context }),
  z.strictObject({ kind: z.literal('declined'), card, reason: z.string(), brief, context }),
  z.strictObject({
    kind: z.literal('ended'),
    // A notice queued before outcomes were kept came only from failed runs.
    outcome: z.enum(['finished', 'stopped', 'cancelled']).default('stopped'),
    card,
    text: z.string(),
    link: z.string().optional().transform(same),
    brief,
    context,
  }),
  z.strictObject({
    kind: z.literal('question_update'),
    question: z.string(),
    update,
    context,
    held: z.literal(true).exactOptional(),
  }),
  z.strictObject({
    kind: z.literal('ask'),
    follows: z.string(),
    card,
    question: z.string(),
    brief,
    ask: z.strictObject({
      kind: z.literal('question'),
      questionId: z.string(),
      options: z.array(z.strictObject({ id: z.string(), label: z.string() })),
      recommended: z.string().optional().transform(same),
    }),
    people: z.array(person),
    again: person.optional().transform(same),
    context,
  }),
  z.strictObject({
    kind: z.literal('health'),
    state: z.enum(healthStates),
    summary: z.string(),
    context,
  }),
]);

/**
 * Queues a notice in the transaction of the fact behind it, with every key shape redacted; a repeat of the same dedupe key is kept once.
 * @param open The caller's transaction.
 * @param queued The run it belongs to, its dedupe key and the notice.
 * @returns Once the notice is stored.
 */
export async function enqueueNotice(
  open: DatabaseTransaction,
  queued: {
    readonly runId: RunId | null;
    readonly dedupeKey: string;
    readonly notice: QueuedNotice;
  },
): Promise<void> {
  await enqueue(open, {
    subscriber: notifierSubscriber,
    runId: queued.runId,
    dedupeKey: queued.dedupeKey,
    payload: outward(z.json().parse(JSON.parse(JSON.stringify(queued.notice)))),
    maxAttempts: deliveryRetryPolicy.attempts,
  });
}

/**
 * Queues a notice about EDGAR's own health in the caller's transaction; its dedupe key makes it fire once.
 * @param open The caller's transaction.
 * @param health The run it is about, if any, its dedupe key, its state and the plain sentences people read.
 * @returns Once the notice is stored.
 */
export async function enqueueHealth(
  open: DatabaseTransaction,
  health: {
    readonly runId: RunId | null;
    readonly dedupeKey: string;
    readonly state: HealthState;
    readonly summary: string;
  },
): Promise<void> {
  const { runId, dedupeKey, state, summary } = health;
  await enqueueNotice(open, { runId, dedupeKey, notice: { kind: 'health', state, summary } });
}

/**
 * Finds the run's latest notice that opened a thread, by its dedupe key.
 * shortcut: a notice still waiting to post has no thread yet and is not followed up; follow it once updates come before their first post lands.
 * @param open The caller's transaction.
 * @param run The run.
 * @returns The notice's dedupe key, or undefined when the run never posted one.
 */
export async function postedQuestion(
  open: DatabaseTransaction,
  run: RunId,
): Promise<string | undefined> {
  const posted = await open
    .selectFrom('outbox')
    .select('dedupe_key')
    .where('subscriber', '=', notifierSubscriber)
    .where('run_id', '=', run)
    .where('thread', 'is not', null)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .executeTakeFirst();
  return posted?.dedupe_key;
}

/**
 * Queues one update to the run's latest thread; a run that never posted a notice gets none, so no new thread is opened.
 * @param open The caller's transaction.
 * @param run The run.
 * @param dedupeKey The update's own dedupe key, so a repeat is kept once.
 * @param update What the thread hears.
 * @returns Once the update is queued or skipped.
 */
export async function followThread(
  open: DatabaseTransaction,
  run: RunId,
  dedupeKey: string,
  update: QuestionUpdate,
): Promise<void> {
  const question = await postedQuestion(open, run);
  if (question === undefined) return;
  await enqueueNotice(open, {
    runId: run,
    dedupeKey,
    notice: { kind: 'question_update', question, update },
  });
}

/** An answer a run's thread heard, as its outbox row keeps it. */
const AnsweredRow = z.object({ update: z.object({ kind: z.literal('answered'), by: person }) });

/**
 * Finds who last answered in a run's thread, from the answers its outbox kept.
 * @param open The caller's transaction.
 * @param run The run.
 * @returns The person, or undefined when nobody answered there.
 */
async function lastAnswerer(
  open: DatabaseTransaction,
  run: RunId,
): Promise<NoticePerson | undefined> {
  const rows = await open
    .selectFrom('outbox')
    .select('payload')
    .where('subscriber', '=', notifierSubscriber)
    .where('run_id', '=', run)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  return rows.map((row) => AnsweredRow.safeParse(row.payload)).find((read) => read.success)?.data
    .update.by;
}

/**
 * Queues a run's question: once a person answered in its thread, as an update held for the ask of its wait, which asks again there in one message, naming whoever answered last, as earlier versions did, so the people who know the card hear it; posted on its own otherwise.
 * @param open The caller's transaction.
 * @param queued The run, the question's dedupe key and the question.
 * @returns Once the question is queued.
 */
export async function enqueueQuestion(
  open: DatabaseTransaction,
  queued: { readonly runId: RunId; readonly dedupeKey: string; readonly notice: AskedNotice },
): Promise<void> {
  const thread = await postedQuestion(open, queued.runId);
  const by = thread === undefined ? undefined : await lastAnswerer(open, queued.runId);
  if (thread === undefined || by === undefined) return enqueueNotice(open, queued);
  const { context } = queued.notice;
  await enqueueNotice(open, {
    runId: queued.runId,
    dedupeKey: queued.dedupeKey,
    notice: {
      kind: 'question_update',
      question: thread,
      update: {
        kind: 'asked_again',
        question: queued.notice.question,
        brief: queued.notice.brief,
        by,
      },
      held: true,
      ...(context === undefined ? {} : { context }),
    },
  });
}

const recorded = z.array(z.object({ optionId: z.string(), label: z.string() }));

/**
 * Reads the question a run asked last, when it was held to be asked again in its thread.
 * @param open The caller's transaction.
 * @param run The run.
 * @returns The asked-again update, with its brief and whoever answered last, or undefined when the run's latest question was posted on its own.
 */
async function heldAgain(
  open: DatabaseTransaction,
  run: RunId,
): Promise<Extract<QuestionUpdate, { readonly kind: 'asked_again' }> | undefined> {
  const latest = await open
    .selectFrom('outbox')
    .select('payload')
    .where('subscriber', '=', notifierSubscriber)
    .where('run_id', '=', run)
    .where(sql<boolean>`(payload->>'kind' = 'question' or payload->>'held' = 'true')`)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .executeTakeFirst();
  const read = queuedNotice.safeParse(latest?.payload);
  if (!read.success || read.data.kind !== 'question_update') return undefined;
  return read.data.update.kind === 'asked_again' ? read.data.update : undefined;
}

/**
 * Queues the ask of a person wait in the transaction that parks the run on it, so its answers name the wait step; it follows the run's latest question notice, asks again, with the held update's brief and whoever answered last, when the run's latest question was held for it, and a wait with no question recorded, or no question notice, queues none.
 * shortcut: the ask names nobody to tag, since a run does not record who may answer; name them once it does.
 * @param open The caller's transaction.
 * @param run The run.
 * @param wait The wait step's id, which a repeat for the same step is kept once by, and its name.
 * @returns Once the ask is queued or skipped.
 */
export async function enqueueAsk(
  open: DatabaseTransaction,
  run: RunId,
  wait: { readonly id: StepId; readonly name: string },
): Promise<void> {
  const asked = await open
    .selectFrom('questions')
    .select(['prompt', 'options', 'recommendation'])
    .where('run_id', '=', run)
    .where('wait_step', '=', wait.name)
    .orderBy('asked_at', 'desc')
    .executeTakeFirst();
  const posted = await open
    .selectFrom('outbox')
    .select(['dedupe_key', 'payload'])
    .where('subscriber', '=', notifierSubscriber)
    .where('run_id', '=', run)
    .where(sql<boolean>`payload->>'kind' = 'question'`)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .executeTakeFirst();
  const question = queuedNotice.safeParse(posted?.payload);
  const options = recorded.safeParse(asked?.options);
  if (asked === undefined || posted === undefined || !options.success) return;
  if (!question.success || question.data.kind !== 'question') return;
  const ask = {
    kind: 'question',
    questionId: wait.id,
    options: options.data.map(({ optionId, label }) => ({ id: optionId, label })),
    recommended: asked.recommendation ?? undefined,
  } as const;
  const { card } = question.data;
  const again = await heldAgain(open, run);
  await enqueueNotice(open, {
    runId: run,
    dedupeKey: `${run}:ask:${wait.id}`,
    notice: {
      kind: 'ask',
      follows: posted.dedupe_key,
      card,
      question: asked.prompt,
      brief: again === undefined ? question.data.brief : again.brief,
      ask,
      people: [],
      ...(again?.by === undefined ? {} : { again: again.by }),
    },
  });
}

const kinded = z.looseObject({ kind: z.string() });

/** When this process started, in milliseconds. */
const startedAt = Date.now();

/**
 * Whether an outbox row was written before this process started, read from the time its uuidv7 id begins with.
 * @param id The row's id.
 * @returns True for a row older than this process, false for a newer one or an id with no time.
 */
function writtenBeforeStart(id: string): boolean {
  return Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16) < startedAt;
}

/**
 * Why a row holds no notice this release can read: one with a kind written since this worker started may come from a newer release during an update, so it is tried again later, when a newer worker may post it; one with no kind, or one written before this worker started, which no newer release wrote, never becomes a notice. shortcut: an older release's worker that restarts during an update gives up on a newer release's row written before that restart; read the releases' first starts when that matters.
 * @param message The claimed outbox message.
 * @returns error_notice_unknown, retried with the usual backoff until its attempts run out, or error_notice_invalid, given up at once.
 */
function unreadable(message: OutboxMessage): CallFailure {
  if (!kinded.safeParse(message.payload).success || writtenBeforeStart(message.id))
    return unsendable(problem(errors, 'error_notice_invalid', { row: message.id }));
  const failure = problem(errors, 'error_notice_unknown', { row: message.id });
  return { ...failure, retry: 'temporary', progress: 'not_sent' };
}

/**
 * A permanent failure of a notice nothing can be sent for.
 * @param failure Why, as an engine problem.
 * @returns The call failure.
 */
function unsendable(failure: ReturnType<typeof problem>): CallFailure {
  return { ...failure, retry: 'permanent', progress: 'not_sent' };
}

/**
 * Turns a queued notice into the one the notifier posts: an update or an ask gets the thread its question's post opened, and an ask whose question opened none is posted on its own.
 * @param database The typed database.
 * @param queued The queued notice.
 * @returns The notice, error_notice_thread_missing when an update's question has no thread, or the database failure.
 */
async function noticeOf(
  database: Database,
  queued: QueuedNotice,
): Promise<Result<Notice, CallFailure>> {
  if (queued.kind !== 'question_update' && queued.kind !== 'ask') return ok(queued);
  const key = queued.kind === 'ask' ? queued.follows : queued.question;
  const question = await read(database, (reader) =>
    reader
      .selectFrom('outbox')
      .select('thread')
      .where('subscriber', '=', notifierSubscriber)
      .where('dedupe_key', '=', key)
      .executeTakeFirst(),
  );
  if (!question.ok) return question;
  const thread = question.value?.thread ?? null;
  if (queued.kind === 'ask') {
    const { follows: _follows, ...ask } = queued;
    return ok({ ...ask, thread: thread ?? undefined });
  }
  if (thread === null)
    return err(
      unsendable(problem(errors, 'error_notice_thread_missing', { question: queued.question })),
    );
  const { question: _question, ...update } = queued;
  return ok({ ...update, thread });
}

/**
 * Names in a notice of a run the card filed for its machine-written item, and the item's source, read from the run's settings as delivery renders it, so a card filed just before is found.
 * @param database The typed database.
 * @param run The run the notice belongs to, if any.
 * @param notice The notice.
 * @returns The notice, naming the filed card when there is one, or the database failure.
 */
async function namedCard(
  database: Database,
  run: RunId | null,
  notice: Notice,
): Promise<Result<Notice, CallFailure>> {
  if (run === null || !('card' in notice)) return ok(notice);
  const found = await read(database, (reader) =>
    reader.selectFrom('runs').select('settings').where('id', '=', run).executeTakeFirst(),
  );
  return found.ok ? ok(filedNotice(found.value?.settings, notice)) : found;
}

/**
 * Adds the run's page to a notice, when the run and the page are known.
 * @param notice The notice.
 * @param run The run's page, if known.
 * @returns The notice with the page in its context.
 */
function withRun(notice: Notice, run: string | undefined): Notice {
  return run === undefined ? notice : { ...notice, context: { ...notice.context, run } };
}

/**
 * Copies a first notifier's row to the outbox row of each other notifier mount, in one transaction; a repeat of the copy is kept once, and a question's update or ask is never copied, since its thread belongs to the first notifier.
 * @param database The typed database.
 * @param message The claimed row of the first notifier.
 * @param kind The kind of its notice.
 * @param extras The ids of the other notifier mounts, in mount order.
 * @returns Nothing once copied, or the database failure.
 */
async function copyToExtras(
  database: Database,
  message: OutboxMessage,
  kind: QueuedNotice['kind'],
  extras: readonly string[],
): Promise<Result<void, CallFailure>> {
  if (message.subscriber !== notifierSubscriber || kind === 'question_update' || kind === 'ask')
    return ok(undefined);
  if (extras.length === 0) return ok(undefined);
  return transaction(database, async (open) => {
    for (const mountId of extras)
      await enqueue(open, {
        subscriber: extraNotifierSubscriber(mountId),
        runId: message.runId,
        dedupeKey: message.dedupeKey,
        payload: message.payload,
        maxAttempts: message.maxAttempts,
      });
    return ok(undefined);
  });
}

/**
 * Reads the notice a row holds, as this release can read it.
 * @param message The claimed outbox message.
 * @returns The queued notice, or why it cannot be read.
 */
export function queuedOf(message: OutboxMessage): Result<QueuedNotice, CallFailure> {
  const queued = queuedNotice.safeParse(message.payload);
  return queued.success ? ok(queued.data) : err(unreadable(message));
}

/**
 * Builds what a notifier is handed for a row: the notice with its question's thread, the card filed for its run and the run's page, under the row's id as the operation id.
 * @param database The typed database.
 * @param message The claimed outbox message.
 * @param queued The notice it holds.
 * @param runPage Links the run to its page in the web console.
 * @returns The delivery, or the failure.
 */
export async function deliveryFrom(
  database: Database,
  message: OutboxMessage,
  queued: QueuedNotice,
  runPage: RunPage,
): Promise<Result<NoticeDelivery, CallFailure>> {
  const found = await noticeOf(database, queued);
  if (!found.ok) return found;
  const notice = await namedCard(database, message.runId, found.value);
  if (!notice.ok) return notice;
  const run = message.runId === null ? undefined : runPage(message.runId);
  return ok({ operationId: message.id, notice: withRun(notice.value, run) });
}

/**
 * Finds the one person the first notifier posts a notice to instead of its channel: the person who started the run, when the notifier can hold their thread; an ask in a thread goes there.
 * @param database The typed database.
 * @param notifier The notifier of the row's mount.
 * @param message The claimed outbox message.
 * @param notice The notice.
 * @returns The person, undefined for the channel, or the database failure.
 */
async function postedTo(
  database: Database,
  notifier: Notifier,
  message: OutboxMessage,
  notice: Notice,
): Promise<Result<NoticeRecipient | undefined, CallFailure>> {
  const threaded = notice.kind === 'ask' && notice.thread !== undefined;
  if (message.subscriber !== notifierSubscriber || threaded || !postsToPeople(notifier))
    return ok(undefined);
  return askerOf(database, message.runId, notice.kind);
}

/**
 * Says whether a notifier can post a notice to one person in chat and follow it in that thread.
 * @param notifier The notifier, if one is mounted.
 * @returns True when it can.
 */
export function postsToPeople(notifier: Notifier | undefined): boolean {
  return notifier?.personal?.channel === 'chat' && notifier.personal.holds !== undefined;
}

/**
 * Delivers one notice once: with no notifier it is skipped, and so is a reply to one person's own request, such as a review done, which never reaches a channel or another notifier mount, since it reaches its person on their own row; a held update is never posted, as the ask after it says it, and settles in its question's thread; a first notifier's row is first copied to every other notifier mount, on each attempt, so its failure never stops theirs; a retried row first asks the notifier whether its operation id was already posted, so a crash between the post and the settle never posts twice; a question, a decline or an ending of a run goes to the person who started it when they hear it in chat, and to the notifier's channel when they cannot be reached there.
 * @param database The typed database.
 * @param notifier The notifier extension of the row's mount, or undefined when none is mounted.
 * @param message The claimed outbox message, whose id is the operation id.
 * @param signal Cancels the call.
 * @param runPage Links the message's run to its page in the web console, which the notice then carries.
 * @param extras The ids of the notifier mounts after the first, which a first notifier's row is copied to.
 * @returns The thread the post opened or found, skipped, or why it failed, a failed copy included.
 */
export async function deliverNotice(
  database: Database,
  notifier: Notifier | undefined,
  message: OutboxMessage,
  signal: AbortSignal,
  runPage: RunPage = () => undefined,
  extras: readonly string[] = [],
): Promise<Result<OutboxSent, CallFailure>> {
  if (notifier === undefined) return ok('skipped');
  const queued = queuedNotice.safeParse(message.payload);
  if (!queued.success) return err(unreadable(message));
  if (routeOf(queued.data.kind).to === 'person') return ok('skipped');
  const copied = await copyToExtras(database, message, queued.data.kind, extras);
  if (!copied.ok) return copied;
  const built = await deliveryFrom(database, message, queued.data, runPage);
  if (!built.ok) return built;
  const { notice } = built.value;
  const held = queued.data.kind === 'question_update' && queued.data.held === true;
  if (held && notice.kind === 'question_update') return ok({ thread: notice.thread });
  const to = await postedTo(database, notifier, message, notice);
  if (!to.ok) return to;
  const delivery = to.value === undefined ? built.value : { ...built.value, to: to.value };
  if (message.attempts > 1) {
    const found = await notifier.find(delivery, signal);
    if (!found.ok) return found;
    if (found.value !== 'absent') return ok({ thread: found.value.thread });
  }
  const sent = await notifier.post(delivery, signal);
  const unreachable =
    to.value !== undefined &&
    !sent.ok &&
    sent.error.retry === 'permanent' &&
    sent.error.progress === 'refused';
  const posted = unreachable ? await notifier.post(built.value, signal) : sent;
  return posted.ok ? ok({ thread: posted.value.thread }) : posted;
}
