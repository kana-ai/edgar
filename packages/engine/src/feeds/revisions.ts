import { runId, type FeedComment } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { cardNameOf } from '../delivery/endings';
import type { RunStatus } from '../machine/run';
import { filedCard, ofCards } from './family';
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
    .where('runs.project_id', '=', project)
    .where(pullUrl, 'is not', null)
    .$if(url !== undefined, (query) => query.where(pullUrl, '=', url ?? ''))
    .where('runs.status', 'not in', endedStatuses)
    .orderBy('runs.created_at', 'desc')
    .orderBy('steps.seq', 'desc');
}

/** A run a comment may revise: unfinished, holding the pull request it opened, its card's short key when its feeder gave one, and the card Edgar filed for it on its tracker, which the revision writes to as well. */
interface Revisable {
  readonly id: string;
  readonly title: string;
  readonly ticket: string | null;
  readonly key: string | undefined;
  readonly filed: { readonly tracker: string; readonly card: string } | undefined;
}

/**
 * Finds the run a comment can revise: in the feed's project, not ended, whatever it is doing, so a comment written while it decides again after a push is never dropped, holding a step output with the pull request it opened, and either started from the card the comment is on, or a retry of such a run, or the run whose card Edgar filed and the comment is on, or owning the pull request it is on; revise and answer runs never count.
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
    .executeTakeFirst();
  if (row === undefined) return undefined;
  const { key } = await cardNameOf(open, runId.parse(row.id));
  const { tracker, card, ...run } = row;
  const filed = tracker === null || card === null ? undefined : { tracker, card };
  return { ...run, key, filed };
}

/** The comments of one page that revise one run, the feed of the run's project, the feed items that hold them, and the outcome slot of the newest. */
export interface Revision {
  readonly parent: Revisable;
  readonly feed: CommentFeed;
  readonly comments: FeedComment[];
  readonly items: string[];
  slot: number;
}
