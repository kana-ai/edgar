import {
  err,
  healthStates,
  ok,
  problem,
  type CallFailure,
  type HealthState,
  type Notice,
  type NoticeCard,
  type NoticeContext,
  type NoticeDelivery,
  type NoticePerson,
  type NoticePull,
  type NoticeRecipient,
  type Notifier,
  type QuestionUpdate,
  type Result,
  type RunId,
  type StepId,
} from '@edgar/core';
import { jsonb, read, transaction, type Database, type DatabaseTransaction } from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';
import { deliveryRetryPolicy } from '../budget/budget';
import { errors } from '../error';
import { filedNotice } from '../feeds/mirror';
import { feedHome } from '../feeds/moves';
import { enqueue, type OutboxMessage, type OutboxSent } from './outbox';
import { outward } from './owe';
import { askerOf, chatPeopleOf } from './people';
import { eventOf, routeOf, type HealthEvent, type Route } from './routes';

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

/** A notice as a run queues it; an update names its question by the question's dedupe key, and an ask the question it follows, since only the question's post learns the thread; a review done names no thread, since delivery finds its pull request's announcement. A held update is a question asked again that the ask of its wait says, so it is never posted on its own. */
export type QueuedNotice =
  | Extract<Notice, { readonly kind: 'pulls_ready' | 'question' | 'declined' | 'ended' | 'health' }>
  | Omit<Extract<Notice, { readonly kind: 'review_done' }>, 'thread'>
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
  finding: z.string().exactOptional(),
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
const change = z.enum(['bug_fix', 'improvement', 'security_fix', 'performance_fix']);
const queuedNotice: z.ZodType<QueuedNotice> = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('pulls_ready'),
    change: change.optional().transform(same),
    source: z.string().optional().transform(same),
    ...announced,
    draft: z.boolean().exactOptional(),
    context,
  }),
  z.strictObject({
    kind: z.literal('review_done'),
    ...announced,
    change: change.exactOptional(),
    source: z.string().exactOptional(),
    context,
  }),
  z.strictObject({
    kind: z.literal('question'),
    card,
    question: z.string(),
    brief,
    personal: z.literal(true).exactOptional(),
    context,
  }),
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
 * Queues a notice in the transaction of the fact behind it, with every key shape redacted, unless the reporting table sends its kind of message nowhere or only to the run's card; a repeat of the same dedupe key is kept once.
 * @param open The caller's transaction.
 * @param queued The run it belongs to, its dedupe key and the notice.
 * @returns Once the notice is stored or skipped.
 */
export async function enqueueNotice(
  open: DatabaseTransaction,
  queued: {
    readonly runId: RunId | null;
    readonly dedupeKey: string;
    readonly notice: QueuedNotice;
  },
): Promise<void> {
  const route = routeOf(eventOf(queued.notice));
  if (route.to === 'none' || route.to === 'card') return;
  await enqueue(open, {
    subscriber: notifierSubscriber,
    runId: queued.runId,
    dedupeKey: queued.dedupeKey,
    payload: outward(z.json().parse(JSON.parse(JSON.stringify(queued.notice)))),
    maxAttempts: deliveryRetryPolicy.attempts,
  });
}

/**
 * Queues a notice about EDGAR's own health in the caller's transaction when the reporting table mails its kind of message to the admins, and nothing otherwise; its dedupe key makes it fire once.
 * @param open The caller's transaction.
 * @param health The run it is about, if any, its dedupe key, what kind of health message it is, its state and the plain sentences people read.
 * @returns Once the notice is stored or skipped.
 */
export async function enqueueHealth(
  open: DatabaseTransaction,
  health: {
    readonly runId: RunId | null;
    readonly dedupeKey: string;
    readonly event: HealthEvent;
    readonly state: HealthState;
    readonly summary: string;
  },
): Promise<void> {
  const { runId, dedupeKey, event, state, summary } = health;
  if (routeOf(event).to !== 'admins') return;
  await enqueueNotice(open, { runId, dedupeKey, notice: { kind: 'health', state, summary } });
}

/**
 * Names a run's card family: the mount its card came from, which the feed named in its settings reads, and the card's id there; a run with no feed or no card, such as a pull request review, is a family of its own.
 * @param run The run.
 * @returns The family's name, as SQL.
 */
function familyOf(run: RunId): RawBuilder<string> {
  return sql<string>`COALESCE((SELECT 'card:' || feed.extension || ':' || own.ticket FROM runs own JOIN feeds feed ON feed.project_id = ${feedHome('own')} AND feed.name = own.settings->>'feed' WHERE own.id = ${run} ORDER BY feed.archived_at DESC NULLS FIRST LIMIT 1), 'run:' || ${run}::text)`;
}

/**
 * Holds a run's card family until the caller's transaction ends, so two runs of one card find or queue its question post one after the other.
 * @param open The caller's transaction.
 * @param run The run.
 * @returns Once held.
 */
export async function holdCard(open: DatabaseTransaction, run: RunId): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${familyOf(run)}, 0))`.execute(open);
}

/**
 * Finds the latest question, decline or ask of the run's card that opened or joined a thread, by its dedupe key, across the card's family: the run's own, its retries, its revisions and a run of the same card in another project, which share its mount and its ticket, never a card with the same id from another mount; an announcement's thread, such as a ready pull request's, is never followed.
 * shortcut: an update or a close finds only a posted notice; follow one still waiting to post once updates come before their first post lands.
 * @param open The caller's transaction.
 * @param run The run.
 * @param waiting Whether a notice still waiting to post counts, as for a question that will join its thread.
 * @returns The notice's dedupe key, or undefined when the run's card never posted one.
 */
export async function postedQuestion(
  open: DatabaseTransaction,
  run: RunId,
  waiting = false,
): Promise<string | undefined> {
  const posted = await open
    .selectFrom('outbox')
    .select('dedupe_key')
    .where('subscriber', '=', notifierSubscriber)
    .where(
      sql<boolean>`(run_id = ${run} OR run_id IN (SELECT card.id FROM runs card JOIN feeds feed ON feed.project_id = ${feedHome('card')} AND feed.name = card.settings->>'feed' WHERE ${sql<string>`'card:' || feed.extension || ':' || card.ticket`} = ${familyOf(run)}))`,
    )
    .where(
      waiting
        ? sql<boolean>`(thread IS NOT NULL OR status IN ('pending', 'sending'))`
        : sql<boolean>`thread IS NOT NULL`,
    )
    .where(sql<boolean>`payload->>'kind' in ('question', 'declined', 'ask')`)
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

const recorded = z.array(z.object({ optionId: z.string(), label: z.string() }));

/** The question an ask follows: the key of the row whose thread it joins, the card, the brief, and whoever answered last when it asks again. */
interface Followed {
  readonly follows: string;
  readonly card: NoticeCard;
  readonly brief: string | undefined;
  readonly again: NoticePerson | undefined;
}

/**
 * Finds the question the run asked last, which its ask follows: its own question row, or, when it asked again in a card's thread, the row that thread belongs to; a run that queued neither has none, so no ask is queued without the question it belongs to.
 * @param open The caller's transaction.
 * @param run The run.
 * @returns What the ask follows, or undefined.
 */
async function followedOf(open: DatabaseTransaction, run: RunId): Promise<Followed | undefined> {
  const latest = await open
    .selectFrom('outbox')
    .select(['dedupe_key', 'payload'])
    .where('subscriber', '=', notifierSubscriber)
    .where('run_id', '=', run)
    .where(sql<boolean>`(payload->>'kind' = 'question' or payload->>'held' = 'true')`)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .executeTakeFirst();
  const read = queuedNotice.safeParse(latest?.payload);
  if (latest === undefined || !read.success) return undefined;
  const asked = read.data;
  if (asked.kind === 'question')
    return { follows: latest.dedupe_key, card: asked.card, brief: asked.brief, again: undefined };
  if (asked.kind !== 'question_update' || asked.update.kind !== 'asked_again') return undefined;
  const thread = await open
    .selectFrom('outbox')
    .select('payload')
    .where('subscriber', '=', notifierSubscriber)
    .where('dedupe_key', '=', asked.question)
    .executeTakeFirst();
  const opened = queuedNotice.safeParse(thread?.payload);
  const card = opened.success && 'card' in opened.data ? opened.data.card : undefined;
  if (card === undefined) return undefined;
  return { follows: asked.question, card, brief: asked.update.brief, again: asked.update.by };
}

/**
 * Queues the ask of a person wait in the transaction that parks the run on it, so its answers name the wait step; it follows the run's latest question, or the card's thread its question was asked again in, with the brief and whoever answered last, and names every option, an unnamed one by its id; a wait with no question recorded, or a run that queued no question, queues none.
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
  const options = recorded.safeParse(asked?.options);
  const followed = await followedOf(open, run);
  if (asked === undefined || !options.success || followed === undefined) return;
  const named = options.data.map(({ optionId, label }) => ({
    id: optionId,
    label: label.trim() === '' ? optionId : label,
  }));
  const ask = {
    kind: 'question',
    questionId: wait.id,
    options: named,
    recommended: asked.recommendation ?? undefined,
  } as const;
  await enqueueNotice(open, {
    runId: run,
    dedupeKey: `${run}:ask:${wait.id}`,
    notice: {
      kind: 'ask',
      follows: followed.follows,
      card: followed.card,
      question: asked.prompt,
      brief: followed.brief,
      ask,
      people: [],
      ...(followed.again === undefined ? {} : { again: followed.again }),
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
 * Turns a queued notice into the one the notifier posts: an update or an ask gets the thread its question's post opened.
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
 * Copies a first notifier's row to the outbox row of each other notifier mount, in one transaction, when its kind of message is posted in a channel or mailed to the admins; a repeat of the copy is kept once, and a thread reply or a message for one person is never copied, since its thread belongs to the first notifier.
 * @param database The typed database.
 * @param message The claimed row of the first notifier.
 * @param route The route of its kind of message.
 * @param extras The ids of the other notifier mounts, in mount order.
 * @returns Nothing once copied, or the database failure.
 */
async function copyToExtras(
  database: Database,
  message: OutboxMessage,
  route: Route,
  extras: readonly string[],
): Promise<Result<void, CallFailure>> {
  const shared = route.to === 'channel' || route.to === 'admins';
  if (message.subscriber !== notifierSubscriber || !shared || extras.length === 0)
    return ok(undefined);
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
 * Builds what a notifier is handed for a row: the notice with its question's thread, the card filed for its run, the chat account and addresses of each person it names, and the run's page, under the row's id as the operation id.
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
  const named = await namedCard(database, message.runId, found.value);
  if (!named.ok) return named;
  const notice = await chatPeopleOf(database, message.runId, named.value);
  if (!notice.ok) return notice;
  const run = message.runId === null ? undefined : runPage(message.runId);
  return ok({ operationId: message.id, notice: withRun(notice.value, run) });
}

/**
 * Selects the rows whose own pull requests list any of some pull requests by link, as an announcement or a review done lists them.
 * @param pulls The pull requests, at least one.
 * @returns The condition, as SQL.
 */
function listing(pulls: readonly NoticePull[]): RawBuilder<boolean> {
  const lists = pulls.map(
    (pull) => sql<boolean>`payload->'pulls' @> ${jsonb([{ url: pull.url }])}`,
  );
  return sql<boolean>`(${sql.join(lists, sql` OR `)})`;
}

/** The latest announcement of a pull request a notifier mount was given: its thread, null while it waits to post, and when it was queued. */
interface Announcement {
  readonly thread: string | null;
  readonly at: Date;
}

/**
 * Finds the latest announcement of some pull requests that a notifier mount was given: a later one, such as a retry's, wins, and one still waiting to post counts with no thread yet; one that failed for good, or that sits in a direct conversation, does not count.
 * @param database The typed database.
 * @param notifier The mount's notifier, which tells a direct conversation.
 * @param subscriber The mount's outbox subscriber.
 * @param pulls The pull requests, at least one.
 * @returns The announcement, undefined for none, or the database failure.
 */
async function latestAnnouncement(
  database: Database,
  notifier: Notifier,
  subscriber: string,
  pulls: readonly NoticePull[],
): Promise<Result<Announcement | undefined, CallFailure>> {
  const found = await read(database, (reader) =>
    reader
      .selectFrom('outbox')
      .select(['thread', 'created_at'])
      .where('subscriber', '=', subscriber)
      .where(sql<boolean>`payload->>'kind' = 'pulls_ready'`)
      .where(sql<boolean>`(thread IS NOT NULL OR status IN ('pending', 'sending'))`)
      .where(listing(pulls))
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .executeTakeFirst(),
  );
  if (!found.ok) return found;
  const row = found.value;
  if (row === undefined || (row.thread !== null && notifier.personal?.holds?.(row.thread) === true))
    return ok(undefined);
  return ok({ thread: row.thread, at: new Date(row.created_at) });
}

/**
 * Finds the thread of the earliest announcement or review done a notifier mount posted about some pull requests, so a review done stays in their channel: with an announcement, only a review done queued after it that opened a thread of its own, since the announcement's message was gone; a question or a decline, posted elsewhere, and a post in a direct conversation never count.
 * shortcut: reads the first 50 such posts; read further if a pull request ever gathers more direct conversations than that before its first channel post.
 * @param database The typed database.
 * @param notifier The mount's notifier, which tells a direct conversation.
 * @param subscriber The mount's outbox subscriber.
 * @param pulls The pull requests, at least one.
 * @param after The latest posted announcement, if any.
 * @returns The thread, undefined for none, or the database failure.
 */
async function earliestThread(
  database: Database,
  notifier: Notifier,
  subscriber: string,
  pulls: readonly NoticePull[],
  after: { readonly thread: string; readonly at: Date } | undefined,
): Promise<Result<string | undefined, CallFailure>> {
  const found = await read(database, (reader) =>
    reader
      .selectFrom('outbox')
      .select('thread')
      .where('subscriber', '=', subscriber)
      .where('thread', 'is not', null)
      .where(sql<boolean>`payload->>'kind' IN ('pulls_ready', 'review_done')`)
      .where(listing(pulls))
      .$if(after !== undefined, (query) =>
        query
          .where(sql<boolean>`payload->>'kind' = 'review_done'`)
          .where('created_at', '>', after?.at ?? new Date(0))
          .where('thread', '<>', after?.thread ?? ''),
      )
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .limit(50)
      .execute(),
  );
  if (!found.ok) return found;
  const threads = found.value.flatMap((row) => (row.thread === null ? [] : [row.thread]));
  return ok(threads.find((thread) => notifier.personal?.holds?.(thread) !== true));
}

/**
 * Finds the channel thread a review done replies under: the latest announcement of its pull request that the row's own notifier mount was given, unless a later review done had to open a thread of its own because the announcement's message was gone, else the earliest announcement or review done that mount posted about the pull request; with none, it is posted on its own, and that post is the thread later review dones reply under. While the announcement still waits to post, the review done waits through every attempt but its last, about 20 to 40 minutes, and then goes on without it, so waiting never makes it fail for good.
 * shortcut: reads the mount's posts by their payload, which no index covers; index the pull request's link if this read grows slow on a large outbox.
 * @param database The typed database.
 * @param notifier The row's notifier.
 * @param message The claimed row of the notice, whose subscriber names the mount.
 * @param delivery What the notifier is handed for the row.
 * @returns The delivery, with the thread when one is found, `error_notice_announcement_pending` to wait, or the database failure.
 */
async function underAnnouncement(
  database: Database,
  notifier: Notifier,
  message: OutboxMessage,
  delivery: NoticeDelivery,
): Promise<Result<NoticeDelivery, CallFailure>> {
  const { notice } = delivery;
  if (notice.kind !== 'review_done' || notice.pulls.length === 0) return ok(delivery);
  const latest = await latestAnnouncement(database, notifier, message.subscriber, notice.pulls);
  if (!latest.ok) return latest;
  const announced = latest.value;
  if (announced?.thread === null && message.attempts < message.maxAttempts) {
    const pull = notice.pulls[0]?.url ?? '';
    const waiting = problem(errors, 'error_notice_announcement_pending', { pull });
    return err({ ...waiting, retry: 'temporary', progress: 'not_sent' });
  }
  const thread = announced?.thread ?? undefined;
  const posted =
    announced === undefined || thread === undefined ? undefined : { ...announced, thread };
  const earliest = await earliestThread(
    database,
    notifier,
    message.subscriber,
    notice.pulls,
    posted,
  );
  if (!earliest.ok) return earliest;
  const root = earliest.value ?? thread;
  return ok(root === undefined ? delivery : { ...delivery, notice: { ...notice, thread: root } });
}

/**
 * Says whether a notifier is a mail list rather than a chat: its sender to one person sends email.
 * @param notifier The notifier.
 * @returns True for a mail list.
 */
function listed(notifier: Notifier): boolean {
  return notifier.personal?.channel === 'email';
}

/**
 * Says whether a notifier mount posts a row, as the reporting table routes its kind of message: a channel post and a thread reply go to a chat, never a mail list; a feed problem goes only to a mail list; a question for one person goes only through the first notifier, when it can post to one person; anything else is posted by no notifier.
 * @param notifier The notifier of the row's mount.
 * @param message The claimed outbox message.
 * @param route The route of the row's kind of message.
 * @returns True when this mount posts it.
 */
function carries(notifier: Notifier, message: OutboxMessage, route: Route): boolean {
  switch (route.to) {
    case 'channel':
    case 'thread':
      return !listed(notifier);
    case 'admins':
      return listed(notifier);
    case 'person':
      return (
        route.chat === true && message.subscriber === notifierSubscriber && postsToPeople(notifier)
      );
    case 'none':
    case 'card':
      return false;
    default:
      route satisfies never;
      throw new Error('unreachable');
  }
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
 * Finds the one person a row for one person goes to: the person who asked for its run, when they hear its event in chat and linked an account; any other row goes where its kind posts.
 * @param database The typed database.
 * @param message The claimed outbox message.
 * @param route The route of the row's kind of message.
 * @returns The person, undefined for nobody or for a row with no one person, or the database failure.
 */
async function personOf(
  database: Database,
  message: OutboxMessage,
  route: Route,
): Promise<Result<NoticeRecipient | undefined, CallFailure>> {
  if (route.to !== 'person') return ok(undefined);
  return askerOf(database, message.runId, route.event);
}

/**
 * Says whether an ask or an update may be posted: only once the question it follows posted and opened a thread, which it joins; while that question still waits to post, it waits too, as a question of a second run of the card does, and one whose question was never posted, or reached nobody, is skipped, so neither posts on its own.
 * @param database The typed database.
 * @param queued The queued notice.
 * @returns True to post, false to skip, a temporary failure to wait, or the database failure.
 */
async function joinable(
  database: Database,
  queued: QueuedNotice,
): Promise<Result<boolean, CallFailure>> {
  const follows =
    queued.kind === 'ask'
      ? queued.follows
      : queued.kind === 'question_update'
        ? queued.question
        : undefined;
  if (follows === undefined) return ok(true);
  const found = await read(database, (reader) =>
    reader
      .selectFrom('outbox')
      .select(['thread', 'status'])
      .where('subscriber', '=', notifierSubscriber)
      .where('dedupe_key', '=', follows)
      .executeTakeFirst(),
  );
  if (!found.ok) return found;
  const row = found.value;
  if (row !== undefined && row.thread !== null) return ok(true);
  if (row?.status !== 'pending' && row?.status !== 'sending') return ok(false);
  const waiting = problem(errors, 'error_notice_thread_missing', { question: follows });
  return err({ ...waiting, retry: 'temporary', progress: 'not_sent' });
}

/**
 * The same delivery posted on its own: an ask or a review done without its thread.
 * @param delivery The delivery.
 * @returns The delivery with no thread.
 */
function alone(delivery: NoticeDelivery): NoticeDelivery {
  const { notice } = delivery;
  if (notice.kind !== 'ask' && notice.kind !== 'review_done') return delivery;
  return { ...delivery, notice: { ...notice, thread: undefined } };
}

/**
 * Says whether a failure means the first message of the thread a delivery replies in is gone, in a channel, so it is posted on its own instead; a direct conversation never moves to a channel.
 * @param notifier The notifier.
 * @param delivery The delivery.
 * @param failure Why the notifier refused.
 * @returns True for an ask or a review done whose channel thread is gone.
 */
function threadGone(notifier: Notifier, delivery: NoticeDelivery, failure: CallFailure): boolean {
  const { notice } = delivery;
  const threaded = notice.kind === 'ask' || notice.kind === 'review_done';
  if (!threaded || notice.thread === undefined || failure.kind !== 'not_found') return false;
  return notifier.personal?.holds?.(notice.thread) !== true;
}

/**
 * Posts a delivery once: a retried row first asks the notifier whether its operation id was already posted, so a crash between the post and the settle never posts twice; an ask or a review done whose channel thread's first message is gone, whether the read back or the post finds it gone, is looked up and posted again on its own, as a new post; a direct conversation never moves to a channel.
 * @param notifier The notifier.
 * @param delivery The delivery.
 * @param attempts The attempts the row spent, this one included.
 * @param signal Cancels the call.
 * @returns The thread the post opened or found, or why it failed.
 */
async function postOnce(
  notifier: Notifier,
  delivery: NoticeDelivery,
  attempts: number,
  signal: AbortSignal,
): Promise<Result<OutboxSent, CallFailure>> {
  let sending = delivery;
  if (attempts > 1) {
    let found = await notifier.find(sending, signal);
    if (!found.ok && threadGone(notifier, sending, found.error)) {
      sending = alone(sending);
      found = await notifier.find(sending, signal);
    }
    if (!found.ok) return found;
    if (found.value !== 'absent') return ok({ thread: found.value.thread });
  }
  const posted = await notifier.post(sending, signal);
  if (posted.ok) return ok({ thread: posted.value.thread });
  if (!threadGone(notifier, sending, posted.error)) return posted;
  const again = await notifier.post(alone(sending), signal);
  return again.ok ? ok({ thread: again.value.thread }) : again;
}

/**
 * Delivers one notice once, where the reporting table routes its kind of message: with no notifier, or on a mount that does not carry it, it is skipped, so a mail list never gets a channel post and a chat never gets a mail for the admins; a held update is never posted, as the ask after it says it, and settles in its question's thread; a first notifier's row is first copied to every other notifier mount, on each attempt, so its failure never stops theirs; a retried row first asks the notifier whether its operation id was already posted, so a crash between the post and the settle never posts twice; an ask waits for the question it follows and never posts on its own; a review done replies in a channel thread about its pull request, under its latest announcement by the same mount, waiting while that announcement still waits to post but never past its own last attempt, else under that mount's earliest announcement or review done of it, and is posted on its own only when there is none; a message for one person goes to them in chat, and when they cannot be reached there it fails for good, so the run's journal notes it, never to a channel.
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
  const route = routeOf(eventOf(queued.data));
  const copied = await copyToExtras(database, message, route, extras);
  if (!copied.ok) return copied;
  if (!carries(notifier, message, route)) return ok('skipped');
  const posting = await joinable(database, queued.data);
  if (!posting.ok) return posting;
  if (!posting.value) return ok('skipped');
  const built = await deliveryFrom(database, message, queued.data, runPage);
  if (!built.ok) return built;
  const placed = await underAnnouncement(database, notifier, message, built.value);
  if (!placed.ok) return placed;
  const { notice } = placed.value;
  const held = queued.data.kind === 'question_update' && queued.data.held === true;
  if (held && notice.kind === 'question_update') return ok({ thread: notice.thread });
  const to = await personOf(database, message, route);
  if (!to.ok) return to;
  if (route.to === 'person' && to.value === undefined)
    return err(unsendable(problem(errors, 'error_notice_unreachable', { row: message.id })));
  const delivery = to.value === undefined ? placed.value : { ...placed.value, to: to.value };
  return postOnce(notifier, delivery, message.attempts, signal);
}
