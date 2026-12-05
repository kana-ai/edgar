import { runId, type FeedComment, type RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { cardNameOf } from '../delivery/endings';
import type { RunStatus } from '../machine/run';
import { pullSignal } from '../store/signals';
import { filedCard, ofCards } from './family';
import type { CommentFeed } from './intake';

/** The run states a run ends in: no comment revises it and no push is handed to it. */
const endedStatuses: readonly RunStatus[] = ['succeeded', 'failed', 'cancelled'];

/** The link of the pull request a step's output holds. */
const pullUrl = sql<string>`steps.output->'pull'->>'url'`;

/** Whether a revision of the run is still unfinished, so it alone writes to the pull request's branch. */
const revising = sql<boolean>`exists (select 1 from runs revision where revision.input->>'runId' = runs.id::text and revision.trigger_key like 'revise:%' and revision.status not in ('succeeded', 'failed', 'cancelled'))`;

/** Whether the run rests: waiting for its pull request's merge or parked, with no revision of it unfinished, so a revision started now is the only writer to its branch. */
const resting = sql<boolean>`(runs.status = 'parked' or (runs.status = 'waiting' and runs.wait_signal = ${pullSignal})) and not ${revising}`;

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
    .where('runs.project_id', '=', project)
    .where(pullUrl, 'is not', null)
    .$if(url !== undefined, (query) => query.where(pullUrl, '=', url ?? ''))
    .where('runs.status', 'not in', endedStatuses)
    .orderBy('runs.created_at', 'desc')
    .orderBy('steps.seq', 'desc');
}

/** A run a comment may revise: unfinished, holding the pull request it opened, whether it rests so a revision may start now, its card's short key when its feeder gave one, and the card Edgar filed for it on its tracker, which the revision writes to as well. */
export interface Revisable {
  readonly id: string;
  readonly resting: boolean;
  readonly title: string;
  readonly ticket: string | null;
  readonly key: string | undefined;
  readonly filed: { readonly tracker: string; readonly card: string } | undefined;
}

/**
 * Finds the run a comment can revise: in the feed's project, not ended, whatever it is doing, so a comment written while it decides again after a push is never dropped, with whether it rests so a revision may start now, holding a step output with the pull request it opened, and either started from the card the comment is on, or a retry of such a run, or the run whose card Edgar filed and the comment is on, or owning the pull request it is on; revise and answer runs never count.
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
      'runs.title',
      'runs.ticket',
      resting.as('resting'),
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
 * Finishes a revisable run from its row: its card's short key and the card Edgar filed for it.
 * @param open The transaction.
 * @param row The run's row.
 * @returns The run.
 */
async function revisableOf(
  open: DatabaseTransaction,
  row: {
    readonly id: string;
    readonly title: string;
    readonly ticket: string | null;
    readonly resting: boolean;
    readonly tracker: string | null;
    readonly card: string | null;
  },
): Promise<Revisable> {
  const { key } = await cardNameOf(open, runId.parse(row.id));
  const { tracker, card, ...run } = row;
  const filed = tracker === null || card === null ? undefined : { tracker, card };
  return { ...run, key, filed };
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
      'runs.title',
      'runs.ticket',
      resting.as('resting'),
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
 * Tells whether a run has a revision still unfinished, so a catch-up of its own would race that revision's push.
 * @param open The transaction.
 * @param run The run.
 * @returns True while a revision of it is unfinished.
 */
export async function revisionUnderWay(open: DatabaseTransaction, run: RunId): Promise<boolean> {
  const row = await open
    .selectFrom('runs')
    .select(revising.as('revising'))
    .where('runs.id', '=', run)
    .executeTakeFirst();
  return row?.revising === true;
}

/** The comments of one page that revise one run, the feed of the run's project, the feed items that hold them, and the outcome slot of the newest. */
export interface Revision {
  readonly parent: Revisable;
  readonly feed: CommentFeed;
  readonly comments: FeedComment[];
  readonly items: string[];
  slot: number;
}
