import type { QuestionUpdate, RunId, Slot } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { enqueueHealth, enqueueNotice, followThread, postedQuestion, type RunPage } from './notify';
import { owe } from './owe';
import { cancelledOf } from './cancelled';
import { tellRequesterEnded } from './requester';
import { stopKey, turnOf } from './turn';
import { trackerCard } from '../feeds/mirror';

/** How a run's thread hears it ended. */
type EndedOutcome = Extract<QuestionUpdate, { readonly kind: 'ended' }>['outcome'];

/** Each way the engine itself ends a run: what the card is told, as earlier versions handed a card back (why it stopped, whose fault it is, and what a person does next: a failed run can be retried, a parked one waits for a person), what the run's thread hears, and the one sentence a chat channel shows, a statement and never a question. */
const endings = {
  failed: {
    outcome: 'failed',
    text: 'I stopped: a step of this run failed, and I could not get past it. This is a fault in me rather than in this card. If it looks like a one-off, retry the run from its page and I will pick it up again.',
    brief:
      'My run stopped on a fault in me, not in this card. A retry from its page picks it up again.',
  },
  deadline: {
    outcome: 'timed_out',
    text: 'I stopped: the run ran out of time. If it was just a slow day, retry the run from its page and I will try again with a fresh deadline.',
    brief: 'My run ran out of time. A retry from its page starts it with a fresh deadline.',
  },
  budget: {
    outcome: 'failed',
    text: 'I stopped: the run spent its budget, and I was told not to spend more. It may simply be a big change. If it is worth more, retry the run from its page and it starts with a fresh budget.',
    brief: 'My run spent its whole budget. A retry from its page starts it with a fresh budget.',
  },
  unanswered: {
    outcome: 'timed_out',
    text: 'I stopped: what I was waiting for did not come in time. Once it has come, retry the run from its page and I will pick it up again.',
    brief:
      'What my run was waiting for did not come in time. A retry once it has come picks it up.',
  },
  crashed: {
    outcome: 'failed',
    text: 'I stopped: the run broke off too many times, so a person needs to look at it. This is a fault in me rather than in this card, and its run page shows where it broke off.',
    brief: 'My run broke off too many times. Its run page shows where.',
  },
  unknown: {
    outcome: 'failed',
    text: "I stopped: I can't tell whether my last change went through, so a person needs to check it. Look at the branch and the pull request before you decide on its run page.",
    brief:
      "I can't tell whether my last change went through. The branch and the pull request show what landed.",
  },
  changed: {
    outcome: 'failed',
    text: 'I stopped: EDGAR was updated, and this run cannot go on under the new version. Retry it to start again.',
    brief:
      'EDGAR was updated and this run cannot go on under the new version. A retry starts it again.',
  },
} as const satisfies Record<
  string,
  { readonly outcome: EndedOutcome; readonly text: string; readonly brief: string }
>;

/** What a chat channel is told when a failed run's failure may pass on its own. */
const passingBrief =
  'My run stopped on a failure that may pass on its own. A retry from its page picks it up again.';

/** A way the engine itself ends a run: failed, out of time, out of budget, a wait that ran out, too many crashes, an outcome nobody knows, a changed workflow, or a step that reached its stage's time limit. */
export type Ending = keyof typeof endings | { readonly stage: string };

/**
 * What the card and the thread are told when the engine ends its run this way: a step that reached its stage's limit ran out of time, and gets more under its stage.
 * @param ending How the engine ended the run.
 * @returns The outcome the thread hears, the comment's text and the sentence a chat channel shows.
 */
function saidOf(ending: Ending): {
  readonly outcome: EndedOutcome;
  readonly text: string;
  readonly brief: string;
} {
  if (typeof ending === 'string') return endings[ending];
  const step = ending.stage;
  return {
    outcome: 'timed_out',
    text: `I stopped: the ${step} step ran out of time. If it needs longer, raise timeout_minutes under [stages.${step}] in the project's edgar.toml, then retry the run from its page.`,
    brief: `The ${step} step ran out of time. Its card says how to give it longer.`,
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

/** Where a failed or crashed run stopped, read from the run: its last unfinished step, the cause its failure gives, whether a retry may help, and its card's short key and link, never the tracker's own id, which means nothing to a reader. */
interface Stopped {
  readonly step: string | undefined;
  readonly cause: string | undefined;
  readonly temporary: boolean;
  readonly key: string | undefined;
  readonly url: string | undefined;
  readonly title: string;
}

/** A card as the first run of a retry chain names it: its short key and its link, each when it has one. */
interface CardName {
  readonly key: string | undefined;
  readonly url: string | undefined;
}

/** What people are told when a run ends: the outcome its thread hears, the card comment's text, the run link's name and the sentence a chat channel shows. */
interface Said {
  readonly outcome: EndedOutcome;
  readonly text: string;
  readonly link: string;
  readonly brief: string;
}

/** The part of a run's failure the card is told. */
const RunFailure = z.object({
  message: z.string().nullable().optional(),
  retry: z.string().nullable().optional(),
});

/** The most runs a retry chain is followed up, so a broken chain never loops. */
const retryDepth = 20;

/**
 * Reads a run's card key and link from the first run of its retry chain, since a retry from a later stage starts from that stage's own state, not the card the chain began with.
 * @param open The transaction.
 * @param run The run, a retry or not.
 * @returns The card's short key and link, each undefined when the first run's card has none.
 */
export async function cardNameOf(open: DatabaseTransaction, run: RunId): Promise<CardName> {
  const found = await sql<{ readonly key: string | null; readonly url: string | null }>`
    WITH RECURSIVE chain(id, retry_of, depth) AS (
      SELECT id, retry_of, 0 FROM runs WHERE id = ${run}
      UNION ALL
      SELECT runs.id, runs.retry_of, chain.depth + 1
      FROM runs JOIN chain ON runs.id = chain.retry_of
      WHERE chain.depth < ${retryDepth}
    )
    SELECT runs.input->'item'->>'key' AS key, runs.input->'item'->>'url' AS url
    FROM chain JOIN runs ON runs.id = chain.id
    ORDER BY chain.depth DESC
    LIMIT 1`.execute(open);
  const first = found.rows[0];
  return { key: first?.key ?? undefined, url: first?.url ?? undefined };
}

/**
 * Reads where a run stopped: its last step that did not finish, the cause and retry state of the run's failure, and its card's key, link and title.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @returns Where it stopped; a run with no such step or failure leaves that part unknown.
 */
async function stoppedOf(open: DatabaseTransaction, run: RunId): Promise<Stopped> {
  const row = await open
    .selectFrom('runs')
    .select(['failure', 'title'])
    .where('id', '=', run)
    .executeTakeFirst();
  const step = await open
    .selectFrom('steps')
    .select('name')
    .where('run_id', '=', run)
    .where('status', 'in', ['failed', 'running', 'waiting'])
    .orderBy('seq', 'desc')
    .orderBy('iteration', 'desc')
    .executeTakeFirst();
  const failure = RunFailure.safeParse(row?.failure);
  return {
    step: step?.name,
    cause: failure.success ? (failure.data.message ?? undefined) : undefined,
    temporary: failure.success && failure.data.retry === 'temporary',
    ...(await cardNameOf(open, run)),
    title: row?.title.trim() ?? '',
  };
}

/**
 * Names a step as people read it: its first letter upper case, separators as spaces.
 * @param name The step's name.
 * @returns The shown name.
 */
function shownStep(name: string): string {
  const words = name.replaceAll(/[_.-]+/g, ' ').trim();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/**
 * Ends a cause with a full stop when it has none.
 * @param text The cause.
 * @returns The sentence.
 */
function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * What the card and the thread are told: a failed run names the step it stopped at and why, and says to retry only when its failure may pass on its own; a crashed run names its step; any other ending, or a run whose step is unknown, says what it always said.
 * @param ending How the engine ended the run.
 * @param stopped Where the run stopped.
 * @returns The sentences.
 */
function stoppedText(ending: Ending, stopped: Stopped): string {
  const step = stopped.step === undefined ? undefined : shownStep(stopped.step);
  if (step === undefined || (ending !== 'failed' && ending !== 'crashed')) return endedText(ending);
  if (ending === 'crashed')
    return `I stopped at the ${step} step: the run broke off too many times, so a person needs to look at it. This is a fault in me rather than in this card.`;
  const cause = sentence(stopped.cause ?? 'It failed, and I could not get past it');
  const next = stopped.temporary
    ? 'If it looks like a one-off, retry the run from its page and I will pick it up again.'
    : 'A person needs to look at it before it is retried.';
  return `I stopped at the ${step} step. ${cause} ${next}`;
}

/**
 * The sentence a chat channel shows when a run ends: a failed run whose failure may pass on its own says a retry picks it up, any other ending says what its ending says.
 * @param ending How the engine ended the run.
 * @param stopped Where the run stopped.
 * @param brief The sentence the ending shows in a chat channel.
 * @returns The sentence.
 */
function briefOf(ending: Ending, stopped: Stopped, brief: string): string {
  return ending === 'failed' && stopped.temporary ? passingBrief : brief;
}

/**
 * Names the link to a run's page by its card's key and the step it stopped at, never by the run's id.
 * @param stopped Where the run stopped.
 * @returns The link's name.
 */
function linkName(stopped: Stopped): string {
  const step = stopped.step === undefined ? '' : ` · ${shownStep(stopped.step)}`;
  return `Open run${stopped.key === undefined ? '' : ` ${stopped.key}`}${step}`;
}

/**
 * Names the card comment that says why a run ended; a workflow step that halts writes the same slot, so the card is told once.
 * @param run The run.
 * @returns The slot.
 */
function endedSlot(run: RunId): Slot {
  return `comment:ended:${run}`;
}

/** The comment on a run's card that says why it ended, and the version it was last owed at, zero when it never was. */
interface EndedComment {
  readonly write: { readonly extension: string; readonly target: string; readonly slot: Slot };
  readonly version: number;
}

/**
 * Finds the comment on a run's card that says why it ended.
 * @param open The caller's transaction.
 * @param run The run.
 * @returns The comment, or undefined for a run with no card or no tracker.
 */
export async function endedComment(
  open: DatabaseTransaction,
  run: RunId,
): Promise<EndedComment | undefined> {
  const row = await open
    .selectFrom('runs')
    .select(['ticket', 'settings'])
    .where('id', '=', run)
    .executeTakeFirst();
  const card = row === undefined ? undefined : trackerCard(row.settings, row.ticket);
  if (card === undefined) return undefined;
  const write = { ...card, slot: endedSlot(run) };
  const owed = await open
    .selectFrom('owed_writes')
    .select('version')
    .where('extension', '=', write.extension)
    .where('target', '=', write.target)
    .where('slot', '=', write.slot)
    .executeTakeFirst();
  return { write, version: owed?.version ?? 0 };
}

/**
 * Owes the run's card one comment that says why it ended, unless a step or the engine already owed it since a person last sent the run back; a run with no card or no tracker owes nothing.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @param text What the comment says.
 * @returns Once the comment is owed or skipped.
 */
async function tellCard(open: DatabaseTransaction, run: RunId, text: string): Promise<void> {
  const comment = await endedComment(open, run);
  if (comment === undefined) return;
  const { told } = await turnOf(open, run);
  if (comment.version <= told) await owe(open, { ...comment.write, desired: text, runId: run });
}

/**
 * Queues one ended notice for people: an update in the run's latest thread when it posted one, or else a notice of its own naming the run's card by its key and title, with the card comment's sentence.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @param said The outcome the thread hears, the comment's text, the run link's name and the sentence a chat channel shows.
 * @param stopped Where the run stopped, which names its card by its short key.
 * @returns Once the notice is queued; a repeat is kept once until a person sends the run back.
 */
async function tellPeople(
  open: DatabaseTransaction,
  run: RunId,
  said: Said,
  stopped: Stopped,
): Promise<void> {
  const dedupeKey = await stopKey(open, run, 'ended');
  const question = await postedQuestion(open, run);
  if (question !== undefined) {
    const update: QuestionUpdate = {
      kind: 'ended',
      outcome: said.outcome,
      said: said.text,
      link: said.link,
      brief: said.brief,
    };
    await enqueueNotice(open, {
      runId: run,
      dedupeKey,
      notice: { kind: 'question_update', question, update },
    });
    return;
  }
  const card = { id: stopped.key, url: stopped.url, title: stopped.title, source: undefined };
  await enqueueNotice(open, {
    runId: run,
    dedupeKey,
    notice: {
      kind: 'ended',
      outcome: 'stopped',
      card,
      text: said.text,
      link: said.link,
      brief: said.brief,
    },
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
 * Tells a run's card, once, why the engine ended it, and people, once, that it stopped: in its thread when it posted one, or else in a notice of its own, in the transaction that ends it, and people, once, when it spent its budget; a second pass owes nothing more until a person sends the run back.
 * shortcut: only the run's own card is told, not the other cards its batch carries; tell those too once batched runs end this way often.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @param ending How the engine ended it.
 * @param page Links the run to its page in the web console; the card's comment links it by the card's key and the step it stopped at, when it is known.
 * @returns Once both are owed or skipped.
 */
export async function tellEnded(
  open: DatabaseTransaction,
  run: RunId,
  ending: Ending,
  page: RunPage = () => undefined,
): Promise<void> {
  const stopped = await stoppedOf(open, run);
  const text = stoppedText(ending, stopped);
  const { outcome, brief } = saidOf(ending);
  const said = { outcome, text, link: linkName(stopped), brief: briefOf(ending, stopped, brief) };
  const url = page(run);
  await tellCard(open, run, url === undefined ? text : `${text}\n\n[${said.link}](${url})`);
  await tellPeople(open, run, said, stopped);
  await tellRequesterEnded(open, run, 'failed', { text });
  if (ending === 'budget') await tellBudget(open, run);
}

/**
 * Tells a cancelled run's card, once, why it was cancelled when a step declined it or a member cancelled it, its latest thread that it was cancelled, and the person who started it why, unless they cancelled it; a run that never posted a thread is told nothing there, and a card closed or taken elsewhere is told nothing more; a second pass tells nothing until a person sends the run back.
 * @param open The transaction that cancels the run.
 * @param run The run.
 * @returns Once the update is queued or skipped.
 */
export async function tellCancelled(open: DatabaseTransaction, run: RunId): Promise<void> {
  const why = await cancelledOf(open, run);
  if (why.card !== undefined) await tellCard(open, run, why.card);
  const dedupeKey = await stopKey(open, run, 'ended');
  await followThread(open, run, dedupeKey, { kind: 'ended', outcome: 'cancelled' });
  await tellRequesterEnded(open, run, 'cancelled', { text: why.told, by: why.by });
}
