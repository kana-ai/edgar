import { runId, type FeedComment, type RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { cardNameOf } from '../delivery/endings';
import type { RunStatus } from '../machine/run';
import { pullSignal, sendSignal, writerSignal } from '../store/signals';
import { filedCard, ofCards } from './family';
import { fedBy } from './moves';
import type { CommentFeed } from './intake';

/** The run states a run ends in: no comment revises it and no push is handed to it. */
const endedStatuses: readonly RunStatus[] = ['succeeded', 'failed', 'cancelled'];

/** The link of the pull request a step's output holds. */
const pullUrl = sql<string>`steps.output->'pull'->>'url'`;

/**
 * Selects the steps of a project's unfinished runs whose output holds a pull request, newest run and step first, whatever the run is doing, so a run deciding again after a push still counts; the comment intake finds the run a comment revises from it, and a hand-over the run that opened the pull request it pushed to.
 * @param open The transaction.
 * @param project The project.
 * @param url The pull request's link, to select only the runs that hold it; any pull request when left out.
 * @returns The query, with nothing selected yet.
 */
export function pullRuns(open: DatabaseTransaction, project: string, url?: string) {
  return open
    .selectFrom('runs')
    .innerJoin('steps', 'steps.run_id', 'runs.id')
    .where(fedBy('runs', project))
    .where(pullUrl, 'is not', null)
    .$if(url !== undefined, (query) => query.where(pullUrl, '=', url ?? ''))
    .where('runs.status', 'not in', endedStatuses)
    .orderBy('runs.created_at', 'desc')
    .orderBy('steps.seq', 'desc');
}

/** A run a comment may revise: unfinished, its project, holding the pull request it opened, whether it rests so a revision may start now, its card's short key when its feeder gave one, and the card Edgar filed for it on its tracker, which the revision writes to as well. */
export interface Revisable {
  readonly id: string;
  readonly project_id: string;
  readonly resting: boolean;
  readonly title: string;
  readonly ticket: string | null;
  readonly key: string | undefined;
  readonly filed: { readonly tracker: string; readonly card: string } | undefined;
}

/**
 * Finds the run a comment can revise: one the feed's project speaks for, its own or one moved out under its feed, not ended, whatever it is doing, so a comment written while it decides again after a push is never dropped, with whether it rests so a revision may start now, holding a step output with the pull request it opened, and either started from the card the comment is on, or a retry of such a run, or the run whose card Edgar filed and the comment is on, or owning the pull request it is on; revise and answer runs never count.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param comment The comment.
 * @param triggered The workflows a comment starts, whose runs never count.
 * @returns The newest such run, or undefined.
 */
export async function revisableRun(
  open: DatabaseTransaction,
  feed: CommentFeed,
  comment: FeedComment,
  triggered: readonly string[],
): Promise<Revisable | undefined> {
  const row = await pullRuns(open, feed.project_id)
    .select([
      'runs.id',
      'runs.project_id',
      'runs.title',
      'runs.ticket',
      sql<string | null>`runs.settings->>'tracker'`.as('tracker'),
      sql<string | null>`runs.settings->>'card'`.as('card'),
    ])
    .$if(triggered.length > 0, (query) => query.where('runs.workflow', 'not in', triggered))
    .where((where) =>
      where.or([
        where.and([where('runs.ticket', '=', comment.on), ofCards(feed.extension)]),
        filedCard(feed.mount ?? feed.extension, comment.on),
        where(pullUrl, '=', comment.onUrl),
      ]),
    )
    .limit(1)
    .executeTakeFirst();
  return row === undefined ? undefined : revisableOf(open, row);
}

/**
 * Finishes a revisable run from its row: its card's short key, the card Edgar filed for it, and whether it rests, read only once its row is locked for the rest of the transaction, so of two transactions that could each start a revision of it, the second waits and then sees the first one's revision.
 * @param open The transaction.
 * @param row The run's row.
 * @returns The run.
 */
async function revisableOf(
  open: DatabaseTransaction,
  row: {
    readonly id: string;
    readonly project_id: string;
    readonly title: string;
    readonly ticket: string | null;
    readonly tracker: string | null;
    readonly card: string | null;
  },
): Promise<Revisable> {
  const id = runId.parse(row.id);
  const { key } = await cardNameOf(open, id);
  const { tracker, card, ...run } = row;
  const filed = tracker === null || card === null ? undefined : { tracker, card };
  return { ...run, key, filed, resting: (await blockerOf(open, id)) === undefined };
}

/** Another run that writes to a run's pull request branch: a revision of it, or a review that holds the branch's claim for its push. */
export interface Writer {
  readonly kind: 'revision' | 'review';
  readonly runId: RunId;
}

/** What keeps a writer off a run's branch: the run itself, working, or another writer. */
export type Blocker = Writer | { readonly kind: 'opener' };

/**
 * Finds another run that writes to a run's branch now: an unfinished revision of it, parked ones included, since a revision holds edits it has not pushed and goes on with them when a person returns it, or a review whose claim is still kept, unless that review ended or parked after a crash, since a returned review starts its stage again at its claim.
 * @param open The transaction.
 * @param run The run.
 * @param except A review whose own claim does not count.
 * @returns The writer, or undefined when none writes.
 */
async function writerOf(
  open: DatabaseTransaction,
  run: RunId,
  except?: RunId,
): Promise<Writer | undefined> {
  const other = except === undefined ? sql`` : sql`and writer.id <> ${except}`;
  const found = await sql<{ readonly kind: string; readonly id: string }>`
    select 'revision' as kind, revision.id::text as id from runs revision join runs opener on opener.id = ${run}
    where revision.project_id = opener.project_id and revision.input->>'runId' = opener.id::text
      and revision.trigger_key like 'revise:%' and revision.status not in ('succeeded', 'failed', 'cancelled')
    union all
    select 'review', writer.id::text from signals claim join runs writer on writer.id::text = claim.payload->>'runId'
    where claim.run_id = ${run} and claim.name = ${writerSignal} and claim.status = 'kept'
      and writer.status not in ('succeeded', 'failed', 'cancelled', 'parked') ${other}
    limit 1`.execute(open);
  const row = found.rows[0];
  if (row === undefined) return undefined;
  return { kind: row.kind === 'revision' ? 'revision' : 'review', runId: runId.parse(row.id) };
}

/**
 * Locks a run's row for the rest of the transaction, then reads what keeps a new writer off its branch in statements of their own, so the read sees every writer a transaction that held the lock before committed: the run itself, unless it waits for its pull request's merge or is parked, or another writer.
 * @param open The transaction.
 * @param run The run.
 * @param except A review whose own claim does not count, as its earlier one.
 * @returns The blocker, or undefined when the run rests with no other writer.
 */
async function blockerOf(
  open: DatabaseTransaction,
  run: RunId,
  except?: RunId,
): Promise<Blocker | undefined> {
  const row = await open
    .selectFrom('runs')
    .select(['status', 'wait_signal'])
    .where('id', '=', run)
    .forUpdate()
    .executeTakeFirst();
  const rests =
    row?.status === 'parked' || (row?.status === 'waiting' && row.wait_signal === pullSignal);
  if (!rests) return { kind: 'opener' };
  return writerOf(open, run, except);
}

/**
 * Lists a run and every run it retries, through `retry_of`, so comments kept for an earlier attempt reach the attempt that now holds the pull request.
 * @param open The transaction.
 * @param run The run.
 * @returns The run's id, then the ids of the runs it retries.
 */
export async function attemptsOf(open: DatabaseTransaction, run: RunId): Promise<RunId[]> {
  const rows = await sql<{ id: string }>`
    WITH RECURSIVE chain (id, retry_of, depth) AS (
      SELECT id, retry_of, 0 FROM runs WHERE id = ${run}
      UNION ALL
      SELECT r.id, r.retry_of, c.depth + 1 FROM runs r JOIN chain c ON r.id = c.retry_of WHERE c.depth < 50
    )
    SELECT id FROM chain ORDER BY depth`.execute(open);
  return rows.rows.map((row) => runId.parse(row.id));
}

/**
 * Finds the newest unfinished run that retries a run, directly or through other retries, so comments kept for the run go to that attempt.
 * @param open The transaction.
 * @param run The run.
 * @returns The attempt and its status, or undefined when every retry ended or there is none.
 */
export async function liveAttempt(
  open: DatabaseTransaction,
  run: RunId,
): Promise<{ readonly id: RunId; readonly status: string } | undefined> {
  const rows = await sql<{ id: string; status: string }>`
    WITH RECURSIVE chain (id, status, created_at, depth) AS (
      SELECT id, status, created_at, 0 FROM runs WHERE retry_of = ${run}
      UNION ALL
      SELECT r.id, r.status, r.created_at, c.depth + 1 FROM runs r JOIN chain c ON r.retry_of = c.id WHERE c.depth < 50
    )
    SELECT id, status FROM chain WHERE status NOT IN ('succeeded', 'failed', 'cancelled')
    ORDER BY created_at DESC LIMIT 1`.execute(open);
  const row = rows.rows[0];
  return row === undefined ? undefined : { id: runId.parse(row.id), status: row.status };
}

/**
 * Reads one run a held comment revises, by its id, as the comment intake reads it.
 * @param open The transaction.
 * @param run The run.
 * @returns The run, or undefined when it ended or holds no pull request.
 */
export async function revisableById(
  open: DatabaseTransaction,
  run: RunId,
): Promise<Revisable | undefined> {
  const row = await open
    .selectFrom('runs')
    .innerJoin('steps', 'steps.run_id', 'runs.id')
    .select([
      'runs.id',
      'runs.project_id',
      'runs.title',
      'runs.ticket',
      sql<string | null>`runs.settings->>'tracker'`.as('tracker'),
      sql<string | null>`runs.settings->>'card'`.as('card'),
    ])
    .where('runs.id', '=', run)
    .where(pullUrl, 'is not', null)
    .where('runs.status', 'not in', endedStatuses)
    .limit(1)
    .executeTakeFirst();
  return row === undefined ? undefined : revisableOf(open, row);
}

/**
 * Finds a revision of a run, or a review that holds its branch's claim, still writing, so a catch-up of its own, or its return to an earlier stage, would race that writer's push; locked, it first locks the run's row for the rest of the transaction, as a writer's start does, so none can start between this read and what the caller sends.
 * @param open The transaction.
 * @param run The run.
 * @param locked Whether to lock the run's row first.
 * @returns The writer, or undefined when none writes.
 */
export async function writerUnderWay(
  open: DatabaseTransaction,
  run: RunId,
  locked = false,
): Promise<Writer | undefined> {
  if (locked)
    await open.selectFrom('runs').select('id').where('id', '=', run).forUpdate().execute();
  return writerOf(open, run);
}

/** The comments of one page that revise one run, the feed of the run's project, the feed items that hold them, and the outcome slot of the newest. */
export interface Revision {
  readonly parent: Revisable;
  readonly feed: CommentFeed;
  readonly comments: FeedComment[];
  readonly items: string[];
  slot: number;
}

/**
 * Claims the branch of the pull request a run opened for a review about to push fixes to it, by the same lock and rest test a revision starts under: only while the run rests and no other writer is under way. The claim covers one push, from the claim to its hand-over, which releases it, and each round claims again under a key of its own; a claim the review still keeps is its own and counts as made.
 * @param open The transaction.
 * @param parent The run that opened the pull request.
 * @param writer The review's run.
 * @param release The review's release.
 * @returns Undefined once the branch is the review's to write to, else what keeps it off.
 */
export async function claimWriter(
  open: DatabaseTransaction,
  parent: RunId,
  writer: RunId,
  release: string,
): Promise<Blocker | undefined> {
  const blocker = await blockerOf(open, parent, writer);
  if (blocker !== undefined) return blocker;
  const claims = await open
    .selectFrom('signals')
    .select('status')
    .where('run_id', '=', parent)
    .where('name', '=', writerSignal)
    .where(sql<string>`payload->>'runId'`, '=', writer)
    .execute();
  if (claims.some((claim) => claim.status === 'kept')) return undefined;
  const sent = await sendSignal(open, {
    runId: parent,
    name: writerSignal,
    dedupeKey: `${writer}:${claims.length + 1}`,
    payload: { runId: writer },
    sender: { kind: 'engine', id: 'writer' },
    release,
  });
  if (!sent.ok)
    throw new Error('the branch could not be claimed for a review', { cause: sent.error });
  return undefined;
}

/**
 * Releases the claims a review holds once its push was handed over, or came to nothing, so the branch is free again while the review waits on a person.
 * @param open The transaction.
 * @param writer The review's run.
 * @returns Once released.
 */
export async function releaseWriter(open: DatabaseTransaction, writer: RunId): Promise<void> {
  await open
    .updateTable('signals')
    .set({ status: 'taken' })
    .where('name', '=', writerSignal)
    .where(sql<string>`payload->>'runId'`, '=', writer)
    .where('status', '=', 'kept')
    .execute();
}
