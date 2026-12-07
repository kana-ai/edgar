import { runId, type FeedComment, type RunId } from '@edgar/core';
import type { DatabaseTransaction, JsonValue } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { runMoves, runStatuses, type RunStatus } from '../machine/run';
import type { Workflow } from '../steps/define';
import { notReplay } from '../store/replay';
import { filedCard, ofCards } from './family';
import { cardText } from './filed';
import { feedHome, fedBy } from './moves';
import type { CommentFeed, CommentOptions } from './intake';
import { retrust } from './retrust';

/** A JSON object, whose other keys stay as they are when a new run sets one. */
const jsonObject = z.record(z.string(), z.json());

/** How a run ended without a merged change, so a comment on its filed card picks the card back up: failed, or cancelled, which a declined run is too. */
const unmerged: readonly RunStatus[] = ['failed', 'cancelled'];

/** The states of a run that still moves. */
const moves: readonly RunStatus[] = runStatuses.filter((status) => runMoves[status].length > 0);

/** The most runs of one filed card read, newest first, to find the one its next run starts from. */
const startLimit = 20;

/** A run a comment or an edit on its filed card picks back up, with the workflow this worker runs it by, the settings and input its next run starts with, its trust decided again and its item holding the card's text when a person edited the card, and the version of that edit when the run it starts from did not carry its text yet. */
export interface Ended {
  readonly id: RunId;
  readonly project_id: string;
  readonly workflow: Workflow;
  readonly title: string;
  readonly ticket: string | null;
  readonly settings: JsonValue;
  readonly input: z.infer<typeof jsonObject>;
  readonly edited: string | undefined;
}

/** The comments of one page that pick one card back up, the feed of the run's project, the feed items that hold them, and the outcome slot of the newest. */
export interface Reopening {
  readonly ended: Ended;
  readonly feed: CommentFeed;
  readonly comments: FeedComment[];
  readonly items: string[];
  slot: number;
}

/** The run a card's next run starts from, as the lookup reads it, with the mount its item came from, by its feed. */
interface Start {
  readonly id: string;
  readonly project_id: string;
  readonly ticket: string | null;
  readonly mount: string | null;
}

/**
 * Reads the card a run started from as its workflow takes it: its own input, or, for an input stored inside a stage's state, the input that state holds.
 * @param stored The run's stored input.
 * @returns The input, or undefined when neither holds an item.
 */
function cardInput(stored: unknown): z.infer<typeof jsonObject> | undefined {
  const outer = jsonObject.safeParse(stored).data;
  const inner = jsonObject.safeParse(outer?.input).data;
  return [outer, inner].find((input) => jsonObject.safeParse(input?.item).success);
}

/**
 * Tells whether a run of the card or its item stops the card from starting again: one that still moves, of the item the card was filed for, its later runs and their retries included, or whose settings name the card, such as a revise run, or about the card itself, such as an answer run; or a later run of the item that succeeded after the card's newest run, which filed a card of its own.
 * @param open The page's transaction.
 * @param start The run the next run would start from, with its item's mount and the project whose feed speaks for the card, so live runs of the card in every project that feed reaches count, the project it moved to included.
 * @param card The tracker mount, the filed card's id, and when its newest run was created.
 * @returns True when one stops it.
 */
async function blocked(
  open: DatabaseTransaction,
  start: Start & { readonly mount: string; readonly home: string },
  card: { readonly tracker: string; readonly id: string; readonly since: Date },
): Promise<boolean> {
  const { ticket } = start;
  const found = await open
    .selectFrom('runs')
    .select('id')
    .where(fedBy('runs', start.home))
    .where(notReplay('runs'))
    .where((where) => {
      const item =
        ticket === null ? [] : [where.and([where('ticket', '=', ticket), ofCards(start.mount)])];
      const about = [filedCard(card.tracker, card.id), where('ticket', '=', card.id)];
      const merged = item.map((family) =>
        where.and([
          where('status', '=', 'succeeded'),
          where('created_at', '>', card.since),
          family,
        ]),
      );
      return where.or([
        where.and([where('status', 'in', moves), where.or([...item, ...about])]),
        ...merged,
      ]);
    })
    .limit(1)
    .executeTakeFirst();
  return found !== undefined;
}

/**
 * Finds the run a team member's comment, or a person's edit, on a card Edgar filed picks back up, among the runs the feed's project speaks for, its own and those moved out under its feed: the card's newest run, comment runs and replays aside, ended failed or cancelled, no run of the card or its item still moves, and no later run of the item succeeded; the next run starts from the card's newest run that started from its beginning, with its trust decided again from its item and the grants as they stand now, and with the card's title and body when a person edited the card after filing. A run that succeeded, a workflow this worker does not run, an input with no item, a feed that is gone or archived and a feed row that cannot be read start nothing.
 * shortcut: a retry a person asks for in the web app at the same moment is not seen until it is stored, so both may start; lock the card's runs if that ever happens.
 * @param open The page's transaction.
 * @param feed The comment's or the card's feed.
 * @param on The filed card's id.
 * @param options The workflows, grants and mount kinds, and the names of the workflows a comment starts or never revises, whose runs never count.
 * @returns The run, or undefined.
 */
export async function endedRun(
  open: DatabaseTransaction,
  feed: CommentFeed,
  on: FeedComment['on'],
  options: CommentOptions & { readonly triggered: readonly string[] },
): Promise<Ended | undefined> {
  const tracker = feed.mount ?? feed.extension;
  const mount = sql<
    string | null
  >`(SELECT f.extension FROM feeds f WHERE f.project_id = ${feedHome('runs')} AND f.name = runs.settings->>'feed' AND f.archived_at IS NULL ORDER BY f.created_at DESC LIMIT 1)`;
  const runs = await open
    .selectFrom('runs')
    .select(['id', 'project_id', 'workflow', 'status', 'title', 'ticket', 'settings', 'input'])
    .select(['retry_from_stage', 'created_at', mount.as('mount')])
    .where(fedBy('runs', feed.project_id))
    .where(filedCard(tracker, on))
    .where(notReplay('runs'))
    .$if(options.triggered.length > 0, (query) =>
      query.where('workflow', 'not in', options.triggered),
    )
    .orderBy('created_at', 'desc')
    .limit(startLimit)
    .execute();
  if (runs[0] === undefined || !unmerged.includes(runs[0].status)) return undefined;
  const start = runs.find((run) => (run.retry_from_stage ?? 0) === 0);
  const workflow = options.workflows.find((candidate) => candidate.name === start?.workflow);
  const input = cardInput(start?.input);
  if (start === undefined || start.mount === null || workflow === undefined || input === undefined)
    return undefined;
  const card = { tracker, id: on, since: runs[0].created_at };
  const home = feed.home ?? feed.project_id;
  if (await blocked(open, { ...start, mount: start.mount, home }, card)) return undefined;
  const live = { access: options.access, kinds: options.kinds };
  const trusted = await retrust(open, start, input, live);
  const decided = trusted.ok ? cardInput(trusted.value.input) : undefined;
  if (!trusted.ok || decided === undefined) return undefined;
  const { title, ticket, project_id } = start;
  const id = runId.parse(start.id);
  const { settings } = trusted.value;
  const text = await cardText(open, settings, decided);
  const carried = cardInput(text.input) ?? decided;
  return { id, project_id, workflow, title, ticket, settings, input: carried, edited: text.edited };
}
