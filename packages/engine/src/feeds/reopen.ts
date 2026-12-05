import { runId, type FeedComment, type RunId } from '@edgar/core';
import type { DatabaseTransaction, JsonValue } from '@edgar/database';
import { z } from 'zod';
import { runMoves, type RunStatus } from '../machine/run';
import type { Workflow } from '../steps/define';
import { notReplay } from '../store/replay';
import { filedCard } from './family';
import type { CommentFeed } from './intake';

/** A JSON object, whose other keys stay as they are when a new run sets one. */
const jsonObject = z.record(z.string(), z.json());

/** How a run ended without a merged change, so a comment on its filed card picks the card back up: failed, or cancelled, which a declined run is too. */
const unmerged: readonly RunStatus[] = ['failed', 'cancelled'];

/** A run a comment on its filed card picks back up, with the workflow this worker runs it by, and the settings, input and item its next run starts from. */
export interface Ended {
  readonly id: RunId;
  readonly workflow: Workflow;
  readonly title: string;
  readonly ticket: string | null;
  readonly settings: JsonValue;
  readonly input: z.infer<typeof jsonObject>;
  readonly item: z.infer<typeof jsonObject>;
}

/** The comments of one page that pick one card back up, the feed of the run's project, the feed items that hold them, and the outcome slot of the newest. */
export interface Reopening {
  readonly ended: Ended;
  readonly feed: CommentFeed;
  readonly comments: FeedComment[];
  readonly items: string[];
  slot: number;
}

/**
 * Finds the run a comment on a card Edgar filed picks back up: in the feed's project, of the card the comment is on, while no run of that card still moves and its newest run, comment runs aside, ended failed or cancelled; it is that card's newest run that started from its beginning, so its input is the card as its workflow takes it. A run that succeeded, a replay, a workflow this worker does not run and an input with no item never count.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param comment The comment.
 * @param options The workflows this worker runs, and the names of the ones a comment starts or never revises, whose runs never count.
 * @returns The run, or undefined.
 */
export async function endedRun(
  open: DatabaseTransaction,
  feed: CommentFeed,
  comment: FeedComment,
  options: { readonly workflows: readonly Workflow[]; readonly triggered: readonly string[] },
): Promise<Ended | undefined> {
  const runs = await open
    .selectFrom('runs')
    .select([
      'id',
      'workflow',
      'status',
      'title',
      'ticket',
      'settings',
      'input',
      'retry_from_stage',
    ])
    .where('project_id', '=', feed.project_id)
    .where(filedCard(feed.mount ?? feed.extension, comment.on))
    .where(notReplay('runs'))
    .orderBy('created_at', 'desc')
    .execute();
  if (runs.some((run) => runMoves[run.status].length > 0)) return undefined;
  const own = runs.filter((run) => !options.triggered.includes(run.workflow));
  if (own[0] === undefined || !unmerged.includes(own[0].status)) return undefined;
  const start = own.find((run) => (run.retry_from_stage ?? 0) === 0);
  const workflow = options.workflows.find((candidate) => candidate.name === start?.workflow);
  const input = jsonObject.safeParse(start?.input);
  const item = jsonObject.safeParse(input.data?.item);
  if (start === undefined || workflow === undefined || !input.success || !item.success)
    return undefined;
  const { title, ticket, settings } = start;
  const id = runId.parse(start.id);
  return { id, workflow, title, ticket, settings, input: input.data, item: item.data };
}
