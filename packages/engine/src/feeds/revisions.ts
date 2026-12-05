import { runId, type FeedComment } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { cardNameOf } from '../delivery/endings';
import { pullSignal } from '../store/signals';
import { filedCard, ofCards } from './family';
import type { CommentFeed } from './intake';

/** A run a comment may revise: ready to merge or parked after its draft, with the pull request it opened, its card's short key when its feeder gave one, and the card Edgar filed for it on its tracker, which the revision writes to as well. */
interface Revisable {
  readonly id: string;
  readonly title: string;
  readonly ticket: string | null;
  readonly key: string | undefined;
  readonly filed: { readonly tracker: string; readonly card: string } | undefined;
}

/**
 * Finds the run a comment can revise: in the feed's project, waiting for its pull request to merge or parked, holding a step output with the pull request it opened, and either started from the card the comment is on, or a retry of such a run, or the run whose card Edgar filed and the comment is on, or owning the pull request it is on; revise and answer runs never count.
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
  const pull = sql<string>`steps.output->'pull'->>'url'`;
  const row = await open
    .selectFrom('runs')
    .innerJoin('steps', 'steps.run_id', 'runs.id')
    .select([
      'runs.id',
      'runs.title',
      'runs.ticket',
      sql<string | null>`runs.settings->>'tracker'`.as('tracker'),
      sql<string | null>`runs.settings->>'card'`.as('card'),
    ])
    .where('runs.project_id', '=', feed.project_id)
    .$if(triggered.length > 0, (query) => query.where('runs.workflow', 'not in', triggered))
    .where(pull, 'is not', null)
    .where((where) =>
      where.or([
        where.and([
          where('runs.status', '=', 'waiting'),
          where('runs.wait_signal', '=', pullSignal),
        ]),
        where('runs.status', '=', 'parked'),
      ]),
    )
    .where((where) =>
      where.or([
        where.and([where('runs.ticket', '=', comment.on), ofCards(feed.extension)]),
        filedCard(feed.mount ?? feed.extension, comment.on),
        where(pull, '=', comment.onUrl),
      ]),
    )
    .orderBy('runs.created_at', 'desc')
    .orderBy('steps.seq', 'desc')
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
