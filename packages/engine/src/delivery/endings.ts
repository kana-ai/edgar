import type { QuestionUpdate, RunId, Slot } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { z } from 'zod';
import { enqueueHealth, enqueueNotice, followThread, postedQuestion } from './notify';
import { owe } from './owe';

/** How a run's thread hears it ended. */
type EndedOutcome = Extract<QuestionUpdate, { readonly kind: 'ended' }>['outcome'];

/** Each way the engine itself ends a run: what the card is told, as earlier versions handed a card back (why it stopped, whose fault it is, and what a person does next: a failed run can be retried, a parked one waits for a person), and what the run's thread hears. */
const endings = {
  failed: {
    outcome: 'failed',
    text: 'I stopped: a step of this run failed, and I could not get past it. This is a fault in me rather than in this card. If it looks like a one-off, retry the run from its page and I will pick it up again.',
  },
  deadline: {
    outcome: 'timed_out',
    text: 'I stopped: the run ran out of time. If it was just a slow day, retry the run from its page and I will try again with a fresh deadline.',
  },
  budget: {
    outcome: 'failed',
    text: 'I stopped: the run spent its budget, and I was told not to spend more. It may simply be a big change. If it is worth more, retry the run from its page and it starts with a fresh budget.',
  },
  unanswered: {
    outcome: 'timed_out',
    text: 'I stopped: what I was waiting for did not come in time. Once it has come, retry the run from its page and I will pick it up again.',
  },
  crashed: {
    outcome: 'failed',
    text: 'I stopped: the run broke off too many times, so a person needs to look at it. This is a fault in me rather than in this card, and its run page shows where it broke off.',
  },
  unknown: {
    outcome: 'failed',
    text: "I stopped: I can't tell whether my last change went through, so a person needs to check it. Look at the branch and the pull request before you decide on its run page.",
  },
  changed: {
    outcome: 'failed',
    text: 'I stopped: EDGAR was updated, and this run cannot go on under the new version. Retry it to start again.',
  },
} as const satisfies Record<string, { readonly outcome: EndedOutcome; readonly text: string }>;

/** A way the engine itself ends a run: failed, out of time, out of budget, a wait that ran out, too many crashes, an outcome nobody knows, a changed workflow, or a step that reached its stage's time limit. */
export type Ending = keyof typeof endings | { readonly stage: string };

/**
 * What the card and the thread are told when the engine ends its run this way: a step that reached its stage's limit ran out of time, and gets more under its stage.
 * @param ending How the engine ended the run.
 * @returns The outcome the thread hears and the comment's text.
 */
function saidOf(ending: Ending): { readonly outcome: EndedOutcome; readonly text: string } {
  if (typeof ending === 'string') return endings[ending];
  const step = ending.stage;
  return {
    outcome: 'timed_out',
    text: `I stopped: the ${step} step ran out of time. If it needs longer, raise timeout_minutes under [stages.${step}] in the project's edgar.toml, then retry the run from its page.`,
  };
}

/**
 * What the card is told when the engine ends its run this way.
 * @param ending How the engine ended the run.
 * @returns The comment's text.
 */
export function endedText(ending: Ending): string {
  return saidOf(ending).text;
}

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
 * Queues one ended notice for people: an update in the run's latest thread when it posted one, or else a notice of its own naming the run's card by its key and title, with the card comment's sentence.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @param said The outcome the thread hears and the comment's text.
 * @returns Once the notice is queued; a repeat of the same run's notice is kept once.
 */
async function tellPeople(
  open: DatabaseTransaction,
  run: RunId,
  said: { readonly outcome: EndedOutcome; readonly text: string },
): Promise<void> {
  const dedupeKey = `${run}:ended`;
  const question = await postedQuestion(open, run);
  if (question !== undefined) {
    const update: QuestionUpdate = { kind: 'ended', outcome: said.outcome };
    await enqueueNotice(open, {
      runId: run,
      dedupeKey,
      notice: { kind: 'question_update', question, update },
    });
    return;
  }
  const row = await open
    .selectFrom('runs')
    .select(['ticket', 'title'])
    .where('id', '=', run)
    .executeTakeFirst();
  const card = {
    id: row?.ticket ?? undefined,
    url: undefined,
    title: row?.title.trim() ?? '',
    source: undefined,
  };
  await enqueueNotice(open, {
    runId: run,
    dedupeKey,
    notice: { kind: 'ended', card, text: said.text },
  });
}

/**
 * Queues one notice that a run spent its whole budget, naming the run's card title when it has one.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @returns Once the notice is queued.
 */
async function tellBudget(open: DatabaseTransaction, run: RunId): Promise<void> {
  const row = await open
    .selectFrom('runs')
    .select('title')
    .where('id', '=', run)
    .executeTakeFirst();
  const title = row?.title.trim() ?? '';
  const named = title === '' ? 'A run' : `The run for "${title}"`;
  await enqueueHealth(open, {
    runId: run,
    dedupeKey: `${run}:health-budget`,
    state: 'budget',
    summary: `${named} spent its whole budget and stopped. Retry it from its page to give it a fresh budget.`,
  });
}

/**
 * Tells a run's card, once, why the engine ended it, and people, once, that it stopped: in its thread when it posted one, or else in a notice of its own, in the transaction that ends it, and people, once, when it spent its budget; a second pass owes nothing more.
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
  const said = saidOf(ending);
  await tellCard(open, run, said.text);
  await tellPeople(open, run, said);
  if (ending === 'budget') await tellBudget(open, run);
}

/**
 * Tells a cancelled run's latest thread, once, that it was cancelled, in the transaction that cancels it; a run that never posted a thread is told nothing, and its card is told by whoever cancelled it.
 * @param open The transaction that cancels the run.
 * @param run The run.
 * @returns Once the update is queued or skipped.
 */
export async function tellCancelled(open: DatabaseTransaction, run: RunId): Promise<void> {
  await followThread(open, run, `${run}:ended`, { kind: 'ended', outcome: 'cancelled' });
}
