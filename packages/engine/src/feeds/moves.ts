import {
  assigneeOf,
  findingAuthor,
  fromThrowing,
  ok,
  handBackAssignee,
  incidentAuthor,
  personAssignee,
  type AssigneeWrite,
  type Result,
  type RunId,
} from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';
import { owe } from '../delivery/owe';
import { append, type CommitRefusal } from '../store/guard';
import { notReplay, replaying } from '../store/replay';
import { cardMove, cardStage, feedStatuses, type CardAssignee, type CardStage } from './sync';

/** Where a skip noted on a run's journal happened: the mount, the card, the slot, and why. */
export interface Skip {
  readonly mount: string;
  readonly target: string;
  readonly slot: string;
  readonly reason: string;
}

/**
 * Appends delivery_skipped on a run's own journal: what a write to its card left undone and why, written as the run's own release, so the run shows why its card kept its assignee rather than a server log; a replay notes nothing, as it owes nothing.
 * @param open The caller's transaction.
 * @param run The run.
 * @param skip The mount, card, slot and reason.
 * @returns Nothing, or error_run_not_found when the run is gone.
 */
export async function noteSkip(
  open: DatabaseTransaction,
  run: RunId,
  skip: Skip,
): Promise<Result<void, CommitRefusal>> {
  const row = await open
    .selectFrom('runs')
    .select('release')
    .where('id', '=', run)
    .executeTakeFirst();
  if (row === undefined || (await replaying(open, run))) return ok(undefined);
  const data = { mount: skip.mount, target: skip.target, slot: skip.slot, reason: skip.reason };
  const event = { type: 'delivery_skipped', data } as const;
  const noted = await append(open, {
    runId: run,
    actor: { kind: 'engine', id: 'owed_writes' },
    release: row.release,
    event,
  });
  return noted.ok ? ok(undefined) : noted;
}

/** The part of a feed's settings that names the states it moves its cards to. */
const FeedMoves = z.object({ statuses: feedStatuses.optional() });

/** The stages a move to each stage never takes a card back from; a waiting card moves on to working or review again when its run resumes. */
const ahead = {
  working: ['review', 'testing', 'done'],
  review: ['testing', 'done'],
  waiting: ['testing', 'done'],
  testing: ['done'],
  done: [],
} as const satisfies Record<CardStage, readonly CardStage[]>;

/** The stages a move to each stage takes a card on from, even when the tracker counts that state as finished, as a team may count In Testing. */
const behind = {
  working: ['waiting'],
  review: ['working', 'waiting'],
  waiting: ['working', 'review'],
  testing: ['working', 'review', 'waiting'],
  done: ['working', 'review', 'waiting', 'testing'],
} as const satisfies Record<CardStage, readonly CardStage[]>;

/**
 * Turns a flow's move to a stage into the status its feed owes: the state the feed names for the stage, the states of the stages after it, where a card stays, the states of the stages before it, which a card moves on from, and the stage itself, for a tracker that acts on one, as GitHub closes an issue on done. A move back to work on a new request, such as a second review of a pull request, takes the card on from review too.
 * @param settings The settings of the run's feed.
 * @param desired The stage the flow moves the card to.
 * @param again Whether the move starts work on a new request of a card in review.
 * @returns A JSON object of `state`, `ahead`, `behind` and `stage`, or undefined when the feed sets no state for that stage.
 */
function statusMove(settings: unknown, desired: string, again = false): string | undefined {
  const feed = FeedMoves.safeParse(settings);
  const stage = cardStage.safeParse(desired);
  if (!feed.success || !stage.success) return undefined;
  const names = feed.data.statuses ?? {};
  const state = names[stage.data];
  if (state === undefined) return undefined;
  const after = ahead[stage.data].filter((next) => !again || next !== 'review');
  const before: readonly CardStage[] = again
    ? [...behind[stage.data], 'review']
    : behind[stage.data];
  const later = after.flatMap((next) => names[next] ?? []);
  const earlier = before.flatMap((stage) => names[stage] ?? []);
  return JSON.stringify({ state, ahead: later, behind: earlier, stage: stage.data });
}

/** The part of a run's settings that names the card Edgar filed for it on its tracker. */
const RunFiled = z.object({ tracker: z.string().min(1), card: z.string().min(1) });

/**
 * Reads the mount and settings of the project's feed of a name, the run's own feed.
 * @param open The step's transaction.
 * @param project The run's project.
 * @param name The feed's name.
 * @returns The feed's mount and settings, or undefined when the project has none.
 */
async function feedOf(open: DatabaseTransaction, project: string, name: string) {
  return open
    .selectFrom('feeds')
    .select(['extension', 'settings'])
    .where('project_id', '=', project)
    .where('name', '=', name)
    .orderBy('created_at', 'desc')
    .executeTakeFirst();
}

/** The project a run's settings name as the owner of its feed, read as none when it is not a uuid, so a bad value is never a move. */
export const feedProject = z.uuid().optional().catch(undefined);

/** The part of a run's settings that names the feed it came from, and the project that owns that feed when the run was moved to a project that reads no feed of its mount. */
const RunSource = z.object({
  feed: z.string().min(1).optional(),
  feed_project: feedProject,
});

/** A uuid, in the form Postgres writes one, so a value that is not one is read as no move rather than cast. */
const uuidPattern = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

/**
 * Names the project whose feed a run came from, in SQL: the run's own project, or, for a run moved to a project that reads no feed of its item's mount, the project whose feed it still runs under; a `feed_project` that is not a uuid counts as no move.
 * @param alias The runs table's alias in the query, such as `runs`.
 * @returns The project's id.
 */
export function feedHome(alias: string): RawBuilder<string> {
  const named = sql`${sql.ref(`${alias}.settings`)}->>'feed_project'`;
  return sql<string>`coalesce(CASE WHEN ${named} ~* ${uuidPattern} THEN (${named})::uuid END, ${sql.ref(`${alias}.project_id`)})`;
}

/**
 * Tells, in SQL, whether a run is one a project's feeds speak for: a run of the project, or a run moved out of it to a project that reads no feed of its mount, which still runs under the project's feed. Every lookup from a feed or an item to its runs goes through it.
 * @param alias The runs table's alias in the query, such as `runs`.
 * @param project The project's id, or a query that lists projects.
 * @returns The condition.
 */
export function fedBy(alias: string, project: string | RawBuilder<string>): RawBuilder<boolean> {
  const own = sql.ref(`${alias}.project_id`);
  if (typeof project === 'string')
    return sql<boolean>`(${own} = ${project}::uuid OR ${feedHome(alias)} = ${project}::uuid)`;
  return sql<boolean>`(${own} IN (${project}) OR ${feedHome(alias)} IN (${project}))`;
}

/**
 * Names the feed in the settings of every run started for a feed item: its name, and, when the run starts in a project other than the one that owns the feed, that project as `feed_project`, so the run's card, tracker and thread stay the feed's.
 * @param feed The feed's name, the project the run starts in, and the project that owns the feed, when that differs.
 * @param feed.name The feed's name.
 * @param feed.project_id The project the run starts in.
 * @param feed.home The project that owns the feed, if any.
 * @returns The settings' feed fields.
 */
export function feedNamed(feed: {
  readonly name: string;
  readonly project_id: string;
  readonly home?: string | undefined;
}): { readonly feed: string; readonly feed_project?: string } {
  if (feed.home === undefined || feed.home === feed.project_id) return { feed: feed.name };
  return { feed: feed.name, feed_project: feed.home };
}

/**
 * Reads the mount and settings of the feed a run came from, by its name in the project that owns it: the run's own project, or the one its settings name when it was moved to a project that reads no feed of its item's mount.
 * @param open The step's transaction.
 * @param run The run's project and settings.
 * @returns The feed's mount and settings, or undefined when the run came from no feed or its feed is gone.
 */
export async function runFeedOf(
  open: DatabaseTransaction,
  run: { readonly project_id: string; readonly settings: unknown },
) {
  const source = RunSource.safeParse(run.settings);
  if (!source.success || source.data.feed === undefined) return undefined;
  return feedOf(open, source.data.feed_project ?? run.project_id, source.data.feed);
}

/**
 * Reads the settings of the project's live feed of a mount, whatever its name: one that sets `statuses` first, then the newest.
 * @param open The step's transaction.
 * @param project The run's project.
 * @param mount The mount.
 * @returns The feed's settings, or undefined when the project reads no feed from that mount.
 */
async function boardOf(open: DatabaseTransaction, project: string, mount: string) {
  return open
    .selectFrom('feeds')
    .select('settings')
    .where('project_id', '=', project)
    .where('extension', '=', mount)
    .where('archived_at', 'is', null)
    .orderBy(sql`settings ? 'statuses'`, 'desc')
    .orderBy('created_at', 'desc')
    .executeTakeFirst();
}

/** The part of a run's settings that names who wrote its item. */
const RunAuthor = z.object({ intake: z.object({ author: z.object({ id: z.string() }) }) });

/** One status move a run owes: the card it moves and the settings whose `statuses` name the state. */
interface Move {
  readonly card: { readonly extension: string; readonly target: string };
  readonly settings: unknown;
}

/**
 * Tells whether a machine wrote a run's item, such as a log incident or a scanner finding, which has no states of its own.
 * @param settings The run's settings.
 * @returns True for a machine's item.
 */
function machineItem(settings: unknown): boolean {
  const author = RunAuthor.safeParse(settings).data?.intake.author.id ?? '';
  return author.startsWith(incidentAuthor) || author.startsWith(findingAuthor);
}

/**
 * Finds where a status move of a run goes. A run without a filed card moves its item on its feed's mount, by its feed's `statuses`. A run with a card Edgar filed on its tracker moves that card by the project's feeder of the tracker's mount, so it follows the same board as the team's own cards; a machine's item, which has no states of its own, moves it by its own feed's `statuses` when that feeder of the board sets none; a person's item whose feeder sets `statuses` also moves on its own mount, as before it was filed.
 * @param open The step's transaction.
 * @param run The run's project and settings.
 * @param source The run's own feed, if it has one.
 * @param target The item the flow names.
 * @returns The moves, none when no feed names a state.
 */
async function movesOf(
  open: DatabaseTransaction,
  run: { readonly project_id: string; readonly settings: unknown },
  source: { readonly extension: string; readonly settings: unknown } | undefined,
  target: string,
): Promise<readonly Move[]> {
  const own: Move[] =
    source === undefined
      ? []
      : [{ card: { extension: source.extension, target }, settings: source.settings }];
  const filed = RunFiled.safeParse(run.settings);
  if (!filed.success || filed.data.tracker === 'none') return own;
  const card = { extension: filed.data.tracker, target: filed.data.card };
  const board = await boardOf(open, run.project_id, filed.data.tracker);
  const boarded = FeedMoves.safeParse(board?.settings).data?.statuses !== undefined;
  const owns = FeedMoves.safeParse(source?.settings).data?.statuses !== undefined;
  if (machineItem(run.settings))
    return [{ card, settings: boarded ? board?.settings : source?.settings }];
  return [{ card, settings: board?.settings }, ...(owns ? own : [])];
}

/**
 * Reads a flow's status write: the bare stage, or a move that also hands the card over, a JSON object of the stage and who the card goes to.
 * @param desired The status write's desired value.
 * @returns The stage, and who the card goes to when the move names one.
 */
function moveOf(desired: string): { readonly stage: string; readonly assignee?: CardAssignee } {
  const json = fromThrowing(
    (): unknown => JSON.parse(desired),
    () => undefined,
  );
  const move = cardMove.safeParse(json.ok ? json.value : undefined);
  return move.success ? move.data : { stage: desired };
}

/** The run a move hands a card over for: its id, the member who asked for it, if any, its settings, which say whether a machine wrote its item and whether its card is one its item named, and whether its item answers requests. */
interface HandingRun {
  readonly id: RunId;
  readonly requested_by: string | null;
  readonly settings: unknown;
  readonly requested: boolean;
}

/** Whether a run's item answers requests, such as a pull request handed over for review, read from its input or, for a retry from a later stage, the input it kept. */
export const requestedItem = sql<boolean>`(coalesce(runs.input #> '{item,request}', runs.input #> '{input,item,request}') IS NOT NULL)`;

/** The part of a run's settings that says its card is one its item named, a person's own card. */
const RunNamed = z.object({ named: z.literal(true), tracker: z.string(), card: z.string() });

/** The stages a move takes a card its item named to: forward to working and on to review, never back to waiting, never to done. */
const namedStages: ReadonlySet<string> = new Set(['working', 'review']);

/**
 * Tells whether a move goes to the card a run's item named, a person's own card.
 * @param run The run's settings.
 * @param card The card the move goes to.
 * @returns True for the named card.
 */
function namedMove(run: HandingRun, card: Move['card']): boolean {
  const named = RunNamed.safeParse(run.settings);
  return named.success && named.data.tracker === card.extension && named.data.card === card.target;
}

/**
 * Tells whether another live run that the card itself started works on a card, so it owns the card's status.
 * @param open The step's transaction.
 * @param run The run that moves the card.
 * @param card The card.
 * @returns True when such a run is live.
 */
async function cardRunning(
  open: DatabaseTransaction,
  run: RunId,
  card: Move['card'],
): Promise<boolean> {
  const found = await open
    .selectFrom('runs')
    .select('id')
    .where('id', '<>', run)
    .where('ticket', '=', card.target)
    .where('status', 'not in', ['succeeded', 'failed', 'cancelled'])
    .where(notReplay('runs'))
    .limit(1)
    .executeTakeFirst();
  return found !== undefined;
}

/**
 * Reads the member an EDGAR run of the card last handed it to, from the card's owed status, which carries the hand-over in the same write.
 * @param open The step's transaction.
 * @param card The card.
 * @returns The member's email, or undefined when no run of the card handed it to a person since.
 */
async function handedTo(
  open: DatabaseTransaction,
  card: Move['card'],
): Promise<string | undefined> {
  const owed = await open
    .selectFrom('owed_writes')
    .select('desired')
    .where('extension', '=', card.extension)
    .where('target', '=', card.target)
    .where('slot', '=', 'status')
    .executeTakeFirst();
  const assignee = handOverOf(owed?.desired);
  return assignee?.kind === 'person' ? assignee.email : undefined;
}

/** The stage and hand-over an owed status carries. */
const OwedStatus = z.object({ stage: cardStage.optional(), assignee: z.string().optional() });

/**
 * Reads an owed status: the stage it moves its card to and who it hands the card to, in the same write.
 * @param desired The owed status's desired value.
 * @returns What the status carries, empty when it is not one.
 */
function owedStatusOf(desired: unknown): z.infer<typeof OwedStatus> {
  const text = typeof desired === 'string' ? desired : '';
  const json = fromThrowing(
    (): unknown => JSON.parse(text),
    () => undefined,
  );
  return OwedStatus.safeParse(json.ok ? json.value : undefined).data ?? {};
}

/**
 * Reads who an owed status hands its card to, the same write that moves it.
 * @param desired The owed status's desired value.
 * @returns Who the card goes to, or undefined when the status hands it to nobody in particular.
 */
export function handOverOf(desired: unknown): AssigneeWrite | undefined {
  const { assignee } = owedStatusOf(desired);
  return assignee === undefined ? undefined : assigneeOf(assignee);
}

/**
 * Reads the stage an owed status moves its card to.
 * @param desired The owed status's desired value.
 * @returns The stage, or undefined when it is not a status move.
 */
export function stageOfOwed(desired: unknown): CardStage | undefined {
  return owedStatusOf(desired).stage;
}

/**
 * Gives the assignee a move owes: Edgar's own account again, while the member an EDGAR run of the card handed it to still has it, the member who asked for the run by the email they signed in with, which links their tracker account as it links them as a requester, or, for a stopped run of a person's card with no such member, nobody; a person who left the workspace or never was in it is never named, and a machine finding nobody asked for keeps its assignee.
 * @param open The step's transaction.
 * @param run The run, who asked for it, and its settings.
 * @param card The card the move goes to.
 * @param assignee Who the flow hands the card to.
 * @returns The assignee the move carries, or undefined to leave the assignee alone.
 */
async function assigneeFor(
  open: DatabaseTransaction,
  run: HandingRun,
  card: Move['card'],
  assignee: CardAssignee,
): Promise<string | undefined> {
  if (assignee === 'edgar') {
    const email = await handedTo(open, card);
    return email === undefined ? undefined : handBackAssignee(email);
  }
  const member =
    run.requested_by === null
      ? undefined
      : await open
          .selectFrom('members')
          .select('email')
          .where('id', '=', run.requested_by)
          .where('archived_at', 'is', null)
          .executeTakeFirst();
  if (member !== undefined) return personAssignee(member.email);
  const nobody = assignee === 'requester-or-nobody' && !machineItem(run.settings);
  return nobody ? 'none' : undefined;
}

/**
 * Owes a flow's move on each card movesOf finds, by the state its feed names for the stage, and where the move hands the card over, its assignee in the same status write, so a tracker that leaves the card's state alone, such as for a card further along, leaves its assignee alone too; a person the card cannot go to leaves the assignee alone, and the run's own journal says why. A card the run's item named, a person's own card, only moves forward to working and review, never changes hands, and keeps its status while a run the card itself started is live; a run whose item answers a new request takes a card it filed back from review to working.
 * @param open The step's transaction.
 * @param run The run, its project, settings and requester.
 * @param source The run's own feed, if it has one.
 * @param write The flow's status write.
 * @returns Nothing.
 */
async function oweMove(
  open: DatabaseTransaction,
  run: HandingRun & { readonly project_id: string },
  source: { readonly extension: string; readonly settings: unknown } | undefined,
  write: { readonly target: string; readonly desired: string },
): Promise<void> {
  const move = moveOf(write.desired);
  for (const { card, settings } of await movesOf(open, run, source, write.target)) {
    const named = namedMove(run, card);
    if (named && (!namedStages.has(move.stage) || (await cardRunning(open, run.id, card))))
      continue;
    const again = run.requested && !named && move.stage === 'working';
    const desired = statusMove(settings, move.stage, again);
    if (desired === undefined || card.extension === 'none') continue;
    const assignee =
      move.assignee === undefined || named
        ? undefined
        : await assigneeFor(open, run, card, move.assignee);
    const handing = assignee === undefined ? desired : withAssignee(desired, assignee);
    await owe(open, { ...card, slot: 'status', desired: handing, runId: run.id });
    const handed = !named && move.assignee !== undefined && move.assignee !== 'edgar';
    if (assignee === undefined && handed) {
      const skip = { mount: card.extension, target: card.target, slot: 'status', reason: noMember };
      const noted = await noteSkip(open, run.id, skip);
      if (!noted.ok) throw new Error(`run ${run.id} could not note a skipped hand-over`);
    }
  }
}

/** Why a move left the card's assignee alone when no member could take it. */
const noMember = 'no member to hand the card to';

/**
 * Adds who the card goes to to an owed status.
 * @param desired The owed status, a JSON object.
 * @param assignee Who the card goes to, as an assignee write names them.
 * @returns The owed status that hands the card over.
 */
function withAssignee(desired: string, assignee: string): string {
  const move = z.looseObject({}).parse(JSON.parse(desired));
  return JSON.stringify({ ...move, assignee });
}

/**
 * Owes a run's move of its card, as a flow's status write names it, the one path every move takes, a flow's step's or the engine's own when it ends the run: the state each card's feed names for the stage, and who the card goes to in the same write.
 * @param open The transaction the move joins.
 * @param run The run.
 * @param target The card the move names, the run's own item.
 * @param desired The stage, or a JSON object of the stage and who the card goes to.
 * @returns Nothing; a run that is gone moves nothing.
 */
export async function oweCardMove(
  open: DatabaseTransaction,
  run: RunId,
  target: string,
  desired: string,
): Promise<void> {
  const row = await open
    .selectFrom('runs')
    .select(['settings', 'project_id', 'requested_by'])
    .select(requestedItem.as('requested'))
    .where('id', '=', run)
    .executeTakeFirst();
  if (row === undefined) return;
  const source = await runFeedOf(open, row);
  await oweMove(open, { ...row, id: run }, source, { target, desired });
}
