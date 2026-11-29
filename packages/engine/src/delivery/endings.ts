import type { QuestionUpdate, RunId, Slot } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { z } from 'zod';
import { enqueueNotice, notifierSubscriber } from './notify';
import { owe } from './owed';

/** How a run's thread hears it ended. */
type EndedOutcome = Extract<QuestionUpdate, { readonly kind: 'ended' }>['outcome'];

/** Each way the engine itself ends a run: the one sentence the card is told, and what the run's thread hears. */
const endings = {
  failed: {
    outcome: 'failed',
    text: 'I stopped: a step of this run failed, and I could not get past it.',
  },
  deadline: { outcome: 'timed_out', text: 'I stopped: the run ran out of time.' },
  budget: {
    outcome: 'failed',
    text: 'I stopped: the run spent its budget, and I was told not to spend more.',
  },
  unanswered: {
    outcome: 'timed_out',
    text: 'I stopped: what I was waiting for did not come in time.',
  },
  crashed: {
    outcome: 'failed',
    text: 'I stopped: the run broke off too many times, so a person needs to look at it.',
  },
  unknown: {
    outcome: 'failed',
    text: "I stopped: I can't tell whether my last change went through, so a person needs to check it.",
  },
  changed: {
    outcome: 'failed',
    text: 'I stopped: EDGAR was updated, and this run cannot go on under the new version. Retry it to start again.',
  },
} as const satisfies Record<string, { readonly outcome: EndedOutcome; readonly text: string }>;

/** A way the engine itself ends a run: failed, out of time, out of budget, a wait that ran out, too many crashes, an outcome nobody knows, or a changed workflow. */
export type Ending = keyof typeof endings;

/** The part of a run's settings that names the tracker its card comments go to. */
const RunTracker = z.object({ tracker: z.string().min(1) });

/**
 * Names the card comment that says why a run ended; a workflow step that halts writes the same slot, so the card is told once.
 * @param run The run.
 * @returns The slot.
 */
function endedSlot(run: RunId): Slot {
  return `comment:ended:${run}`;
}

/**
 * Owes the run's card one comment that says why it ended, unless that slot is already owed; a run with no card or no tracker owes nothing.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @param text What the comment says.
 * @returns Once the comment is owed or skipped.
 */
async function tellCard(open: DatabaseTransaction, run: RunId, text: string): Promise<void> {
  const row = await open
    .selectFrom('runs')
    .select(['ticket', 'settings'])
    .where('id', '=', run)
    .executeTakeFirst();
  const settings = RunTracker.safeParse(row?.settings);
  if (row === undefined || row.ticket === null || !settings.success) return;
  const extension = settings.data.tracker;
  if (extension === 'none') return;
  const write = { extension, target: row.ticket, slot: endedSlot(run) };
  const owed = await open
    .selectFrom('owed_writes')
    .select('id')
    .where('extension', '=', write.extension)
    .where('target', '=', write.target)
    .where('slot', '=', write.slot)
    .executeTakeFirst();
  if (owed === undefined) await owe(open, { ...write, desired: text, runId: run });
}

/**
 * Queues one update to the run's latest thread saying it stopped; a run that never posted a notice gets none, so no new thread is opened.
 * shortcut: a notice still waiting to post when the run ends has no thread yet and is not followed up; follow it once runs end before their first post lands.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @param outcome How the thread hears it ended.
 * @returns Once the update is queued or skipped.
 */
async function tellThread(
  open: DatabaseTransaction,
  run: RunId,
  outcome: EndedOutcome,
): Promise<void> {
  const posted = await open
    .selectFrom('outbox')
    .select('dedupe_key')
    .where('subscriber', '=', notifierSubscriber)
    .where('run_id', '=', run)
    .where('thread', 'is not', null)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .executeTakeFirst();
  if (posted === undefined) return;
  await enqueueNotice(open, {
    runId: run,
    dedupeKey: `${run}:ended`,
    notice: {
      kind: 'question_update',
      question: posted.dedupe_key,
      update: { kind: 'ended', outcome },
    },
  });
}

/**
 * Tells a run's card, once, why the engine ended it, and its thread, once, that it stopped, in the transaction that ends it; a second pass owes nothing more.
 * shortcut: only the run's own card is told, not the other cards its batch carries; tell those too once batched runs end this way often.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @param ending How the engine ended it.
 * @returns Once both are owed or skipped.
 */
export async function tellEnded(
  open: DatabaseTransaction,
  run: RunId,
  ending: Ending,
): Promise<void> {
  const said = endings[ending];
  await tellCard(open, run, said.text);
  await tellThread(open, run, said.outcome);
}
