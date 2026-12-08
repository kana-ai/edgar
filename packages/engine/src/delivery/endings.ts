import { runId, type RunId, type Slot } from '@edgar/core';
import { jsonb, type DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { followThread, type RunPage } from './notify';
import { owe } from './owe';
import { cancelledOf } from './cancelled';
import { stopKey, turnOf } from './turn';
import { trackerCard } from '../feeds/mirror';
import { oweCardMove, requestedItem, runFeedOf, stageOfOwed } from '../feeds/moves';
import { append } from '../store/guard';

/** The signal one member of a change across repositories keeps on the first attempt of another, once per ending of its run, to say how it stands: a part's ending, its pull request ready or merged, and the ending of the run that planned the change; no wait takes it, so the run hears it at its next step boundary, and the pull watch reads it while the run rests on its pull request. */
export const partEndedSignal = 'part.ended';

/** What the card is told for each way the engine itself ends a run, as earlier versions handed a card back: why it stopped, whose fault it is, and what a person does next; a failed run can be retried, a parked one waits for a person. */
const endings = {
  failed:
    "I stopped: this run failed, and I could not get past it. This is a fault in me, not in this card, and it is recorded with EDGAR's own errors. If it looks like a one-off, retry the run from its page and I will pick it up again.",
  deadline:
    'I stopped: the run ran out of time. If it was just a slow day, retry the run from its page and I will try again with a fresh deadline.',
  budget:
    'I stopped: the run spent its budget, and I was told not to spend more. It may simply be a big change. If it is worth more, retry the run from its page and it starts with a fresh budget.',
  unanswered:
    'I stopped: what I was waiting for did not come in time. Once it has come, retry the run from its page and I will pick it up again.',
  crashed:
    'I stopped: the run broke off too many times, so a person needs to look at it. This is a fault in me, not in this card, and its run page shows where it broke off.',
  unknown:
    "I stopped: I can't tell whether my last change went through, so a person needs to check it. Look at the branch and the pull request before you decide on its run page.",
  changed:
    'I stopped: EDGAR was updated, and this run cannot go on under the new version. Retry it to start again.',
} as const satisfies Record<string, string>;

/** A way the engine itself ends a run: failed, out of time, out of budget, a wait that ran out, too many crashes, an outcome nobody knows, a changed workflow, or a step that reached its stage's time limit. */
export type Ending = keyof typeof endings | { readonly stage: string };

/**
 * What the card is told when the engine ends its run this way: a step that reached its stage's limit says its stage, as the project file names it, ran out of time, and gets more under that stage.
 * @param ending How the engine ended the run.
 * @returns The comment's text.
 */
export function endedText(ending: Ending): string {
  if (typeof ending === 'string') return endings[ending];
  const { stage } = ending;
  return `I stopped: the ${stage} stage ran out of time. If it needs longer, raise timeout_minutes under [stages.${stage}] in the project's edgar.toml, then retry the run from its page.`;
}

/** Why a failed or crashed run stopped, read from the run: the cause its failure gives and what a person can do next, both unknown for a fault in EDGAR itself, whose words are for the run's page, whether a retry may help, and its card's short key, never the tracker's own id, which means nothing to a reader; never a step's name, which is the workflow's own word. */
interface Stopped {
  readonly cause: string | undefined;
  readonly fix: string | undefined;
  readonly temporary: boolean;
  readonly key: string | undefined;
}

/** A card as the first run of a retry chain names it: its short key, when it has one. */
interface CardName {
  readonly key: string | undefined;
}

/** The part of a run's failure the card is told. */
const RunFailure = z.object({
  kind: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
  fix: z.string().nullable().optional(),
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
 * Reads why a run stopped: the cause, fix and retry state of the run's failure, and its card's short key.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @returns Why it stopped; a run with no failure leaves that part unknown.
 */
async function stoppedOf(open: DatabaseTransaction, run: RunId): Promise<Stopped> {
  const row = await open
    .selectFrom('runs')
    .select('failure')
    .where('id', '=', run)
    .executeTakeFirst();
  const failure = RunFailure.safeParse(row?.failure);
  const spoken = failure.success && failure.data.kind !== 'internal' ? failure.data : undefined;
  return {
    cause: spoken?.message ?? undefined,
    fix: spoken?.fix ?? undefined,
    temporary: failure.success && failure.data.retry === 'temporary',
    key: (await cardNameOf(open, run)).key,
  };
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
 * What the card is told: a failed run says why it stopped, then what a person can do next in the words of its failure's fix, once, or, with no fix, says to retry only when its failure may pass on its own; any other ending, a failed run with no cause, or a fault in EDGAR itself, says what it always said. No ending names a step, since a step's name is the workflow's own word, which means nothing on a card.
 * @param ending How the engine ended the run.
 * @param stopped Why the run stopped.
 * @returns The sentences.
 */
function stoppedText(ending: Ending, stopped: Stopped): string {
  if (ending !== 'failed' || stopped.cause === undefined) return endedText(ending);
  const general = stopped.temporary
    ? 'If it looks like a one-off, retry the run from its page and I will pick it up again.'
    : 'A person needs to look at it before it is retried.';
  const next = stopped.fix === undefined ? general : sentence(stopped.fix);
  return `I stopped. ${sentence(stopped.cause)} ${next}`;
}

/**
 * Names the link to a run's page by its card's key, never by the run's id or a step's name.
 * @param stopped Why the run stopped.
 * @returns The link's name.
 */
function linkName(stopped: Stopped): string {
  return `Open run${stopped.key === undefined ? '' : ` ${stopped.key}`}`;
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
  return { write, version: await versionOf(open, write) };
}

/**
 * Reads the version a comment was last owed at.
 * @param open The caller's transaction.
 * @param write The comment's mount, card and slot.
 * @returns The version, zero when it never was.
 */
async function versionOf(open: DatabaseTransaction, write: EndedComment['write']): Promise<number> {
  const owed = await open
    .selectFrom('owed_writes')
    .select('version')
    .where('extension', '=', write.extension)
    .where('target', '=', write.target)
    .where('slot', '=', write.slot)
    .executeTakeFirst();
  return owed?.version ?? 0;
}

/**
 * Finds the comment on a run's own item, such as the pull request a review is on, that says why it ended, for a run whose item answers requests and is not its card: the person who asked is told where they asked.
 * @param open The caller's transaction.
 * @param run The run.
 * @param card Where the run's card comment goes, if anywhere.
 * @returns The comment, or undefined when the item answers no request, came from no feed, or is the card.
 */
async function sourceComment(
  open: DatabaseTransaction,
  run: RunId,
  card: EndedComment['write'] | undefined,
): Promise<EndedComment | undefined> {
  const row = await open
    .selectFrom('runs')
    .select(['ticket', 'settings', 'project_id', requestedItem.as('requested')])
    .where('id', '=', run)
    .executeTakeFirst();
  if (row === undefined || !row.requested || row.ticket === null) return undefined;
  const feed = await runFeedOf(open, row);
  if (feed === undefined) return undefined;
  const write = { extension: feed.extension, target: row.ticket, slot: endedSlot(run) };
  if (card?.extension === write.extension && card.target === write.target) return undefined;
  return { write, version: await versionOf(open, write) };
}

/**
 * Owes the run's card one comment that says why it ended, and the run's own item too when it answers requests and is not the card, such as the pull request a review is on, unless a step or the engine already owed it since a person last sent the run back; a run with no card or no tracker owes nothing on a card.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @param text What the comment says.
 * @returns Once the comments are owed or skipped.
 */
async function tellCard(open: DatabaseTransaction, run: RunId, text: string): Promise<void> {
  const comment = await endedComment(open, run);
  const source = await sourceComment(open, run, comment?.write);
  const { told } = await turnOf(open, run);
  for (const each of [comment, source])
    if (each !== undefined && each.version <= told)
      await owe(open, { ...each.write, desired: text, runId: run });
}

/** The trigger key of the run of one part of a change across repositories: the run that planned it, then the part's project. */
const partKey = /^part:([0-9a-f-]{36}):(.+)$/;

/** The most characters of why a part stopped that its signal keeps, as a part's own ending keeps them. */
const reasonLimit = 2000;

/** A part of a change across repositories as its ending reads it: the run that planned the change, the part's project, the release and how the part's run stands. */
interface PartRun {
  readonly planner: RunId;
  readonly slug: string;
  readonly release: string;
  readonly status: string;
  readonly declined: boolean;
}

/**
 * Reads a run as a part of a change across repositories, by its trigger key.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @returns The part, or undefined for a run that is no part.
 */
async function partOf(open: DatabaseTransaction, run: RunId): Promise<PartRun | undefined> {
  const row = await open
    .selectFrom('runs')
    .innerJoin('projects', 'projects.id', 'runs.project_id')
    .select(['runs.trigger_key', 'runs.release', 'runs.status', 'runs.failure', 'projects.slug'])
    .where('runs.id', '=', run)
    .executeTakeFirst();
  const planner = runId.safeParse(partKey.exec(row?.trigger_key ?? '')?.[1]);
  if (row === undefined || !planner.success) return undefined;
  const { slug, release, status } = row;
  return { planner: planner.data, slug, release, status, declined: row.failure !== null };
}

/**
 * Keeps, once, on the first attempt of the run that planned a change across repositories, that one of its parts failed, with why and what a person can do, under the part's run, so an ending the part told already stands and the merge wait of the run that planned it hears it.
 * @param open The transaction that ends the part.
 * @param run The part's run.
 * @param part The part.
 * @param stopped Why it stopped and what fixes it.
 * @returns Once kept, or skipped when the part told its ending already.
 */
async function keptForPlanner(
  open: DatabaseTransaction,
  run: RunId,
  part: PartRun,
  stopped: { readonly reason: string; readonly fix: string | undefined },
): Promise<void> {
  const first = await firstAttemptOf(open, part.planner);
  const payload = {
    project: part.slug,
    ending: 'failed',
    reason: stopped.reason.slice(0, reasonLimit),
    ...(stopped.fix === undefined ? {} : { fix: stopped.fix.slice(0, reasonLimit) }),
  };
  await open.selectFrom('runs').select('id').where('id', '=', first).forUpdate().execute();
  const kept = await open
    .insertInto('signals')
    .values({
      run_id: first,
      name: partEndedSignal,
      dedupe_key: run,
      payload: jsonb(payload),
      sent_by: 'endings',
    })
    .onConflict((conflict) =>
      conflict
        .columns(['run_id', 'name', 'dedupe_key'])
        .where('status', '<>', 'refused')
        .doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
  if (kept === undefined) return;
  const journaled = await append(open, {
    runId: first,
    actor: { kind: 'engine', id: 'endings' },
    release: part.release,
    event: { type: 'signal_kept', data: { signal: kept.id, name: partEndedSignal } },
  });
  if (!journaled.ok)
    throw new Error("a part's ending could not be kept on the run that planned its change", {
      cause: journaled.error,
    });
}

/**
 * Tells the run that planned a change across repositories that one of its parts failed, as `keptForPlanner` says, in place of the part's card, which only the run that planned the change speaks on; a part parked for a person tells nothing yet. A run that is no part tells nobody.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @param stopped Why it stopped.
 * @returns True for a part, whose card the engine then leaves alone.
 */
async function toldPlanner(
  open: DatabaseTransaction,
  run: RunId,
  stopped: Stopped,
): Promise<boolean> {
  const part = await partOf(open, run);
  if (part === undefined) return false;
  if (part.status === 'failed')
    await keptForPlanner(open, run, part, {
      reason: stopped.cause ?? 'The run stopped.',
      fix: stopped.fix,
    });
  return true;
}

/** The reason a member or a feeder gave for a cancel, as the journal keeps it. */
const CancelReason = z.object({ reason: z.string().min(1).optional() });

/**
 * Tells the run that planned a change across repositories that a person, a feeder or the card's own rule cancelled one of its parts, as a failure with the cancel's reason, so the change is not left waiting on a part that will never open its pull request; a part a step ended, as a decline, told its own ending already.
 * @param open The transaction that cancels the run.
 * @param run The run.
 * @returns Once told or skipped.
 */
async function cancelledPart(open: DatabaseTransaction, run: RunId): Promise<void> {
  const part = await partOf(open, run);
  if (part === undefined || part.status !== 'cancelled' || part.declined) return;
  const asked = await open
    .selectFrom('step_events')
    .select('data')
    .where('run_id', '=', run)
    .where('type', 'in', ['run_cancel_requested', 'run_cancelled'])
    .where('actor_kind', 'in', ['member', 'feeder'])
    .orderBy('n', 'desc')
    .executeTakeFirst();
  const said = CancelReason.safeParse(asked?.data).data?.reason;
  const reason = said === undefined ? 'It was cancelled.' : `It was cancelled: ${said}`;
  await keptForPlanner(open, run, part, { reason, fix: undefined });
}

/**
 * Finds the first run of a retry chain, which keeps what the parts of its change tell it.
 * @param open The transaction.
 * @param run The run, a retry or not.
 * @returns The first run.
 */
async function firstAttemptOf(open: DatabaseTransaction, run: RunId): Promise<RunId> {
  const found = await sql<{ readonly id: string }>`
    WITH RECURSIVE chain(id, retry_of, depth) AS (
      SELECT id, retry_of, 0 FROM runs WHERE id = ${run}
      UNION ALL
      SELECT runs.id, runs.retry_of, chain.depth + 1
      FROM runs JOIN chain ON runs.id = chain.retry_of
      WHERE chain.depth < ${retryDepth}
    )
    SELECT id FROM chain ORDER BY depth DESC LIMIT 1`.execute(open);
  return runId.parse(found.rows[0]?.id ?? run);
}

/**
 * Tells a run's card, once, why the engine ended it, and moves it as a stopped run's card moves, in the transaction that ends it, and nobody else: the reporting table tells a stopped run on its card only, never a channel, a thread or a mail; a second pass owes nothing more until a person sends the run back. A part of a change across repositories tells the run that planned the change instead, as `toldPlanner` says.
 * shortcut: only the run's own card is told, not the other cards its batch carries; tell those too once batched runs end this way often.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @param ending How the engine ended it.
 * @param page Links the run to its page in the web console; the card's comment links it by the card's key, when it is known.
 * @returns Once the comment is owed or skipped.
 */
export async function tellEnded(
  open: DatabaseTransaction,
  run: RunId,
  ending: Ending,
  page: RunPage = () => undefined,
): Promise<void> {
  const stopped = await stoppedOf(open, run);
  if (await toldPlanner(open, run, stopped)) return;
  const text = stoppedText(ending, stopped);
  const url = page(run);
  await tellCard(open, run, url === undefined ? text : `${text}\n\n[${linkName(stopped)}](${url})`);
  await moveCards(open, run, stoppedMove);
}

/** The part of a run's input that names its cards: its trust, its own card, and the other findings its batch carries. */
const RunCards = z.object({
  trust: z.string(),
  item: z.object({ upstreamId: z.string().min(1) }),
  riders: z.array(z.object({ upstreamId: z.string().min(1) })).optional(),
});

/** A stopped run's move: its card waits, with the member who asked for the run, else nobody. */
const stoppedMove = JSON.stringify({ stage: 'waiting', assignee: 'requester-or-nobody' });

/** A quietly cancelled run's move: its card goes back to the stage that says Edgar handles it, with the same assignee. */
const quietMove = 'working';

/**
 * Moves the cards of a team run the engine ended or a member cancelled, through the same owed move a step's stop takes: to waiting, with the member who asked for the run, else nobody, or back to working for a quiet cancel. Only a card the run left working or in review moves, so a run that never took its card leaves it alone, as it leaves a card a step already handed on, such as to a person for a question; an outside author's card, or a run with no card, never moves, and a card its item named, a person's own card, never moves back to waiting or changes hands, as the owed move refuses.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @param desired The move: the stage, or a JSON object of the stage and who the card goes to.
 * @returns Once the moves are owed or skipped.
 */
async function moveCards(open: DatabaseTransaction, run: RunId, desired: string): Promise<void> {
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
    await oweCardMove(open, run, target, desired);
}

/**
 * Moves the cards of a run a member cancelled, back to working for a quiet cancel and to waiting for any other, as `moveCards` says, then tells the run that planned a change across repositories of a cancelled part, as `cancelledPart` says, and a cancelled run's question thread, once, that it is no longer needed when the card was closed where it came from, and nobody else: the reporting table tells a cancelled run nowhere, so a member's cancel, a step's decline and a quiet cancel say nothing, and a run with no question thread, such as one that only announced its pull request, is told nothing; a second pass tells nothing until a person sends the run back.
 * @param open The transaction that cancels the run.
 * @param run The run.
 * @returns Once the update is queued or skipped.
 */
export async function tellCancelled(open: DatabaseTransaction, run: RunId): Promise<void> {
  await cancelledPart(open, run);
  const why = await cancelledOf(open, run);
  if (why.by === 'member') await moveCards(open, run, why.quiet ? quietMove : stoppedMove);
  if (why.quiet || why.by !== 'feeder') return;
  const dedupeKey = await stopKey(open, run, 'ended');
  await followThread(open, run, dedupeKey, { kind: 'ended', outcome: 'cancelled' });
}
