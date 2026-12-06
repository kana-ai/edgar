import type { NoticePerson, NotifyEvent, RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { z } from 'zod';
import {
  enqueueNotice,
  notifierSubscriber,
  holdCard,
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

/**
 * Queues a direct message to the person who asked for a run, when they hear the event in chat and linked an account there, or, when the route allows email, an email when their choices or a missing chat account send it there; nobody gets nothing, and neither does a person who hears it only by email when the route does not allow it.
 * @param open The caller's transaction.
 * @param reported The run, its dedupe key and the notice.
 * @param route The channel route, with the event whose choices the message follows.
 * @returns Once queued or skipped.
 */
async function messageAsker(
  open: DatabaseTransaction,
  reported: Reporting,
  route: Extract<Route, { readonly to: 'channel' }>,
): Promise<void> {
  if (route.asker === undefined) return;
  const event = route.asker;
  const to = await personalRoute(open, reported.runId, event);
  if (to === undefined || (to.channel === 'email' && route.email !== true)) return;
  const { runId, dedupeKey, notice } = reported;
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
 * Queues a message the first chat notifier sends to the person who asked for a run and follows in its own thread, such as a pull request author's question: by email when they hear its event only there or linked no chat account, else as a notifier row, which delivery sends in chat or, when nobody can be reached, keeps dead with a note in the run's journal; never a channel.
 * @param open The caller's transaction.
 * @param reported The run, its dedupe key and the notice.
 * @param event The event whose choices the message follows.
 * @returns Once queued.
 */
async function messagePerson(
  open: DatabaseTransaction,
  reported: Reporting,
  event: NotifyEvent,
): Promise<void> {
  const to = await personalRoute(open, reported.runId, event);
  const { runId, dedupeKey, notice } = reported;
  if (to?.channel !== 'email') return enqueueNotice(open, { runId, dedupeKey, notice });
  await enqueuePersonal(open, {
    runId,
    dedupeKey,
    notice,
    event,
    people: [to.member],
    channel: 'email',
  });
}

/**
 * Queues a run's notice where the one reporting table routes its kind of message, in the transaction of the fact behind it; the kind alone decides, never the notice's text, and a kind the table sends nowhere or only to the card queues nothing.
 * @param open The caller's transaction.
 * @param reported The run, its dedupe key, the notice, and its kind of message when the notice alone does not say it.
 * @returns Once queued or skipped.
 */
export async function report(open: DatabaseTransaction, reported: Reporting): Promise<void> {
  const route: Route = routeOf(reported.event ?? eventOf(reported.notice));
  const { runId, dedupeKey, notice } = reported;
  switch (route.to) {
    case 'none':
    case 'card':
      return;
    case 'channel':
      await enqueueNotice(open, { runId, dedupeKey, notice });
      return messageAsker(open, reported, route);
    case 'thread':
    case 'admins':
      return enqueueNotice(open, { runId, dedupeKey, notice });
    case 'person':
      return route.chat === true
        ? messagePerson(open, reported, route.event)
        : tellPerson(open, reported, route.event);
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
 * Queues a run's question where the reporting table routes it, holding its card family meanwhile: the first is posted on its own, and every later one goes into the thread the first opened, as an update held for the ask of its wait, which asks again there in one message once that post lands, naming whoever answered last when someone did, as earlier versions did, so a card has one post, across its runs.
 * @param open The caller's transaction.
 * @param queued The run, the question's dedupe key and the question.
 * @returns Once the question is queued or skipped.
 */
export async function enqueueQuestion(
  open: DatabaseTransaction,
  queued: { readonly runId: RunId; readonly dedupeKey: string; readonly notice: AskedNotice },
): Promise<void> {
  await holdCard(open, queued.runId);
  const thread = await postedQuestion(open, queued.runId, true);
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
