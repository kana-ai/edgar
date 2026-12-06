import type { RunId, Slot } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { followThread, type RunPage } from './notify';
import { owe } from './owe';
import { cancelledOf } from './cancelled';
import { stopKey, turnOf } from './turn';
import { trackerCard } from '../feeds/mirror';
import { oweCardMove, stageOfOwed } from '../feeds/moves';

/** What the card is told for each way the engine itself ends a run, as earlier versions handed a card back: why it stopped, whose fault it is, and what a person does next; a failed run can be retried, a parked one waits for a person. */
const endings = {
  failed:
    'I stopped: a step of this run failed, and I could not get past it. This is a fault in me rather than in this card. If it looks like a one-off, retry the run from its page and I will pick it up again.',
  deadline:
    'I stopped: the run ran out of time. If it was just a slow day, retry the run from its page and I will try again with a fresh deadline.',
  budget:
    'I stopped: the run spent its budget, and I was told not to spend more. It may simply be a big change. If it is worth more, retry the run from its page and it starts with a fresh budget.',
  unanswered:
    'I stopped: what I was waiting for did not come in time. Once it has come, retry the run from its page and I will pick it up again.',
  crashed:
    'I stopped: the run broke off too many times, so a person needs to look at it. This is a fault in me rather than in this card, and its run page shows where it broke off.',
  unknown:
    "I stopped: I can't tell whether my last change went through, so a person needs to check it. Look at the branch and the pull request before you decide on its run page.",
  changed:
    'I stopped: EDGAR was updated, and this run cannot go on under the new version. Retry it to start again.',
} as const satisfies Record<string, string>;

/** A way the engine itself ends a run: failed, out of time, out of budget, a wait that ran out, too many crashes, an outcome nobody knows, a changed workflow, or a step that reached its stage's time limit. */
export type Ending = keyof typeof endings | { readonly stage: string };

/**
 * What the card is told when the engine ends its run this way: a step that reached its stage's limit ran out of time, and gets more under its stage.
 * @param ending How the engine ended the run.
 * @returns The comment's text.
 */
export function endedText(ending: Ending): string {
  if (typeof ending === 'string') return endings[ending];
  const step = ending.stage;
  return `I stopped: the ${step} step ran out of time. If it needs longer, raise timeout_minutes under [stages.${step}] in the project's edgar.toml, then retry the run from its page.`;
}

/** Where a failed or crashed run stopped, read from the run: its last unfinished step, the cause its failure gives, whether a retry may help, and its card's short key, never the tracker's own id, which means nothing to a reader. */
interface Stopped {
  readonly step: string | undefined;
  readonly cause: string | undefined;
  readonly temporary: boolean;
  readonly key: string | undefined;
}

/** A card as the first run of a retry chain names it: its short key, when it has one. */
interface CardName {
  readonly key: string | undefined;
}

/** The part of a run's failure the card is told. */
const RunFailure = z.object({
  message: z.string().nullable().optional(),
  retry: z.string().nullable().optional(),
});

/** The most runs a retry chain is followed up, so a broken chain never loops. */
const retryDepth = 20;

/**
 * Reads a run's card key from the first run of its retry chain, since a retry from a later stage starts from that stage's own state, not the card the chain began with.
 * @param open The transaction.
 * @param run The run, a retry or not.
 * @returns The card's short key, undefined when the first run's card has none.
 */
export async function cardNameOf(open: DatabaseTransaction, run: RunId): Promise<CardName> {
  const found = await sql<{ readonly key: string | null }>`
    WITH RECURSIVE chain(id, retry_of, depth) AS (
      SELECT id, retry_of, 0 FROM runs WHERE id = ${run}
      UNION ALL
      SELECT runs.id, runs.retry_of, chain.depth + 1
      FROM runs JOIN chain ON runs.id = chain.retry_of
      WHERE chain.depth < ${retryDepth}
    )
    SELECT runs.input->'item'->>'key' AS key
    FROM chain JOIN runs ON runs.id = chain.id
    ORDER BY chain.depth DESC
    LIMIT 1`.execute(open);
  const first = found.rows[0];
  return { key: first?.key ?? undefined };
}

/**
 * Reads where a run stopped: its last step that did not finish, the cause and retry state of the run's failure, and its card's short key.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @returns Where it stopped; a run with no such step or failure leaves that part unknown.
 */
async function stoppedOf(open: DatabaseTransaction, run: RunId): Promise<Stopped> {
  const row = await open
    .selectFrom('runs')
    .select('failure')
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
    key: (await cardNameOf(open, run)).key,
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
 * What the card is told: a failed run names the step it stopped at and why, and says to retry only when its failure may pass on its own; a crashed run names its step; any other ending, or a run whose step is unknown, says what it always said.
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
 * Tells a run's card, once, why the engine ended it, and moves it as a stopped run's card moves, in the transaction that ends it, and nobody else: the reporting table tells a stopped run on its card only, never a channel, a thread or a mail; a second pass owes nothing more until a person sends the run back.
 * shortcut: only the run's own card is told, not the other cards its batch carries; tell those too once batched runs end this way often.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @param ending How the engine ended it.
 * @param page Links the run to its page in the web console; the card's comment links it by the card's key and the step it stopped at, when it is known.
 * @returns Once the comment is owed or skipped.
 */
export async function tellEnded(
  open: DatabaseTransaction,
  run: RunId,
  ending: Ending,
  page: RunPage = () => undefined,
): Promise<void> {
  const stopped = await stoppedOf(open, run);
  const text = stoppedText(ending, stopped);
  const url = page(run);
  await tellCard(open, run, url === undefined ? text : `${text}\n\n[${linkName(stopped)}](${url})`);
  await moveStopped(open, run);
}

/** The part of a run's input that names its cards: its trust, its own card, and the other findings its batch carries. */
const RunCards = z.object({
  trust: z.string(),
  item: z.object({ upstreamId: z.string().min(1) }),
  riders: z.array(z.object({ upstreamId: z.string().min(1) })).optional(),
});

/** A stopped run's move: its card waits, with the member who asked for the run, else nobody. */
const stoppedMove = JSON.stringify({ stage: 'waiting', assignee: 'requester-or-nobody' });

/**
 * Moves the cards of a team run the engine ended as a step's stop moves them, through the same owed move: to waiting, with the member who asked for the run, else nobody. Only a card the run left working or in review moves, so a run that never took its card, such as a pull request's review, leaves it alone, as it leaves a card a step already handed on, such as to a person for a question; an outside author's card, or a run with no card, never moves.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @returns Once the moves are owed or skipped.
 */
async function moveStopped(open: DatabaseTransaction, run: RunId): Promise<void> {
  const row = await open
    .selectFrom('runs')
    .select('input')
    .where('id', '=', run)
    .executeTakeFirst();
  const cards = RunCards.safeParse(row?.input);
  if (!cards.success || cards.data.trust !== 'team') return;
  const moved = await open
    .selectFrom('owed_writes')
    .select('desired')
    .where('run_id', '=', run)
    .where('slot', '=', 'status')
    .orderBy('id', 'desc')
    .executeTakeFirst();
  const stage = stageOfOwed(moved?.desired);
  if (stage !== 'working' && stage !== 'review') return;
  const riders = (cards.data.riders ?? []).map((rider) => rider.upstreamId);
  for (const target of [cards.data.item.upstreamId, ...riders])
    await oweCardMove(open, run, target, stoppedMove);
}

/**
 * Tells a cancelled run's question thread, once, that it is no longer needed when the card was closed where it came from, and nobody else: the reporting table tells a cancelled run nowhere, so a member's cancel, a step's decline and a quiet cancel say nothing, and a run with no question thread, such as one that only announced its pull request, is told nothing; a second pass tells nothing until a person sends the run back.
 * @param open The transaction that cancels the run.
 * @param run The run.
 * @returns Once the update is queued or skipped.
 */
export async function tellCancelled(open: DatabaseTransaction, run: RunId): Promise<void> {
  const why = await cancelledOf(open, run);
  if (why.quiet || !why.closed) return;
  const dedupeKey = await stopKey(open, run, 'ended');
  await followThread(open, run, dedupeKey, { kind: 'ended', outcome: 'cancelled' });
}
