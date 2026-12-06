import type { NoticePerson, NotifyEvent, RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { z } from 'zod';
import {
  enqueueNotice,
  notifierSubscriber,
  postedQuestion,
  type AskedNotice,
  type QueuedNotice,
} from './notify';
import { personalRoute } from './people';
import { enqueuePersonal } from './personal';
import { eventOf, routeOf, type ReportEvent, type Route } from './routes';

/** A notice a run reports: its run, its dedupe key, the notice, and its kind of message when the notice alone does not say it. */
export interface Reporting {
  readonly runId: RunId;
  readonly dedupeKey: string;
  readonly notice: QueuedNotice;
  readonly event?: ReportEvent;
}

/** A sentence break inside a text: an end stop, a space, then more words. */
const sentenceBreak = /[.!?]\s+\S/;

/**
 * Says whether a text reads as raw JSON rather than words, as a headline never should.
 * @param text The text.
 * @returns True for raw JSON.
 */
function rawJson(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.startsWith('{') || trimmed.startsWith('[');
}

/**
 * Says whether a question reads as one question a person answers: one sentence that ends in a question mark, never a statement with a question after it.
 * @param text The question's brief, or its text when it has none.
 * @returns True for one question.
 */
function oneQuestion(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.endsWith('?') && !sentenceBreak.test(trimmed.slice(0, -1));
}

/**
 * Says whether a notice has the shape its kind of message must have to reach people: a headline that is words, never raw JSON; a ready pull request that names one; a question that is one question; a decline that says why; and an ask that names every option.
 * @param notice The notice.
 * @returns True when it may reach people.
 */
function allowed(notice: QueuedNotice): boolean {
  const title = 'card' in notice && notice.card !== undefined ? notice.card.title : '';
  if (rawJson(title)) return false;
  switch (notice.kind) {
    case 'pulls_ready':
      return notice.pulls.length > 0 && !rawJson(notice.summary);
    case 'review_done':
      return !rawJson(notice.summary);
    case 'question':
      return oneQuestion(notice.brief ?? notice.question);
    case 'declined':
      return notice.reason.trim() !== '';
    case 'ask':
      return notice.ask.kind !== 'question' || namesEvery(notice.ask.options);
    case 'ended':
    case 'question_update':
    case 'health':
      return true;
    default:
      notice satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Says whether an ask names its options: it has some, and each label has words.
 * @param options The options.
 * @returns True when every option is named.
 */
function namesEvery(options: readonly { readonly label: string }[]): boolean {
  return options.length > 0 && options.every((option) => option.label.trim() !== '');
}

/**
 * Queues a direct message to the person who asked for a run, when they hear the event in chat and linked an account there; nobody, or a person who hears it only by email, gets nothing.
 * @param open The caller's transaction.
 * @param reported The run, its dedupe key and the notice.
 * @param event The event whose choices the message follows.
 * @returns Once queued or skipped.
 */
async function messageAsker(
  open: DatabaseTransaction,
  reported: Reporting,
  event: NotifyEvent,
): Promise<void> {
  const to = await personalRoute(open, reported.runId, event);
  if (to?.channel !== 'chat') return;
  const { runId, dedupeKey, notice } = reported;
  await enqueuePersonal(open, {
    runId,
    dedupeKey,
    notice,
    event,
    people: [to.member],
    channel: 'chat',
  });
}

/**
 * Queues a message for only the person who asked for a run, on the one channel their choices and linked chat account allow; one that reaches nobody is kept as a notifier row that delivery skips, so the outbox shows it went nowhere.
 * @param open The caller's transaction.
 * @param reported The run, its dedupe key and the notice.
 * @param event The event whose choices the message follows.
 * @returns Once queued.
 */
async function tellPerson(
  open: DatabaseTransaction,
  reported: Reporting,
  event: NotifyEvent,
): Promise<void> {
  const to = await personalRoute(open, reported.runId, event);
  const { runId, dedupeKey, notice } = reported;
  if (to === undefined) return enqueueNotice(open, { runId, dedupeKey, notice });
  await enqueuePersonal(open, {
    runId,
    dedupeKey,
    notice,
    event,
    people: [to.member],
    channel: to.channel,
  });
}

/**
 * Queues a run's notice where the one reporting table routes its kind of message, in the transaction of the fact behind it; a notice whose shape no person should read, such as a raw JSON headline or a question that is not one question, goes nowhere, and so does a kind the table sends nowhere or only to the card.
 * @param open The caller's transaction.
 * @param reported The run, its dedupe key, the notice, and its kind of message when the notice alone does not say it.
 * @returns Once queued or skipped.
 */
export async function report(open: DatabaseTransaction, reported: Reporting): Promise<void> {
  const route: Route = allowed(reported.notice)
    ? routeOf(reported.event ?? eventOf(reported.notice))
    : { to: 'none' };
  const { runId, dedupeKey, notice } = reported;
  switch (route.to) {
    case 'none':
    case 'card':
      return;
    case 'channel':
      await enqueueNotice(open, { runId, dedupeKey, notice });
      return route.asker === undefined ? undefined : messageAsker(open, reported, route.asker);
    case 'thread':
    case 'admins':
      return enqueueNotice(open, { runId, dedupeKey, notice });
    case 'person':
      if (route.chat === true) return enqueueNotice(open, { runId, dedupeKey, notice });
      return tellPerson(open, reported, route.event);
    default:
      route satisfies never;
      throw new Error('unreachable');
  }
}

const person = z.object({ name: z.string(), email: z.string().optional() });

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
  const by = rows.map((row) => AnsweredRow.safeParse(row.payload)).find((read) => read.success)
    ?.data.update.by;
  return by === undefined ? undefined : { name: by.name, email: by.email };
}

/**
 * Queues a run's question where the reporting table routes it: the first is posted on its own, and every later one goes into the thread the first opened, as an update held for the ask of its wait, which asks again there in one message, naming whoever answered last when someone did, as earlier versions did, so a card has one post; a question that is not one question goes nowhere.
 * @param open The caller's transaction.
 * @param queued The run, the question's dedupe key and the question.
 * @returns Once the question is queued or skipped.
 */
export async function enqueueQuestion(
  open: DatabaseTransaction,
  queued: { readonly runId: RunId; readonly dedupeKey: string; readonly notice: AskedNotice },
): Promise<void> {
  if (!allowed(queued.notice)) return;
  const thread = await postedQuestion(open, queued.runId);
  if (thread === undefined) return report(open, queued);
  const by = await lastAnswerer(open, queued.runId);
  const { context, question, brief } = queued.notice;
  await enqueueNotice(open, {
    runId: queued.runId,
    dedupeKey: queued.dedupeKey,
    notice: {
      kind: 'question_update',
      question: thread,
      update: { kind: 'asked_again', question, brief, by },
      held: true,
      ...(context === undefined ? {} : { context }),
    },
  });
}
