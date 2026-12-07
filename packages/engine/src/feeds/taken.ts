import {
  err,
  inBackground,
  ok,
  runId,
  upstreamId,
  type Assignee,
  type CallFailure,
  type Feeder,
  type NoticePerson,
  type ProviderError,
  type Result,
  type RunId,
  type UpstreamId,
} from '@edgar/core';
import {
  read,
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import { followThread } from '../delivery/notify';
import type { OwedTarget } from '../delivery/owed';
import { stopKey } from '../delivery/turn';
import { cancelRun } from '../store/cancel';
import { sql, type RawBuilder } from 'kysely';
import type { RunStatus } from '../machine/run';
import { ofCards } from './family';
import { journalSkips } from './lanes';
import { fedBy, handOverOf } from './moves';

/** What the journal keeps as the reason a run was cancelled when a person took its card. */
const takenReason = 'A person took the card.';

/** What the journal keeps as the reason a run was cancelled when its card left Edgar with no person holding it. */
const leftReason = 'The card is no longer assigned to EDGAR.';

/** What the journal keeps as the reason a write to a run's card was not sent. */
const heldReason = 'the card is not assigned to EDGAR now';

/** Who took a card from Edgar: the person who holds it now, or no one when nobody holds it. */
interface Taken {
  readonly by: NoticePerson | undefined;
}

/** Who a run of a card's retry chain handed the card to: a member by their email, lowercased, or nobody. */
type Handed = { readonly kind: 'person'; readonly email: string } | { readonly kind: 'nobody' };

/**
 * The most unended runs one tick asks about.
 * shortcut: the oldest 200 runs only, page through them when a mount has more unended runs at once.
 */
const unendedLimit = 200;

/** The run statuses that end a run, whose card no longer needs watching. */
const endedStatuses: readonly RunStatus[] = ['succeeded', 'failed', 'cancelled'];

/** The most runs a retry chain is followed up, and then down, so a broken chain never loops. */
const retryDepth = 20;

/** The failure of a write whose skip could not be noted: nothing was sent, so the drain tries it again later. */
const unnoted: CallFailure = { kind: 'unavailable', retry: 'temporary', progress: 'not_sent' };

/** The feed whose mount is checked: its mount and its name, which cancels as the feeder. */
interface CheckedFeed {
  readonly extension: string;
  readonly name: string;
}

/**
 * Reads the unended runs of a card of the mount, whatever they wait on or do, in every project with a feed on it and every project a card was moved to under one of those feeds: the runs the card started and the retries of a run of the card, never a retry of a ticket the mount did not start, which its feeder would not know.
 * @param database The typed database.
 * @param feed The polled feed.
 * @returns Each run with its card, or the database failure.
 */
async function unendedRuns(
  database: Database,
  feed: CheckedFeed,
): Promise<
  Result<
    readonly {
      readonly id: string;
      readonly ticket: string | null;
      readonly planner: string | null;
    }[],
    DatabaseFailure
  >
> {
  const own = sql<boolean>`(${fedBy('runs', mountProjects(feed.extension))} AND ${ofCards(feed.extension)})`;
  return read(database, (open) =>
    open
      .selectFrom('runs')
      .select(['id', 'ticket', sql<string | null>`runs.input->'part'->>'of'`.as('planner')])
      .where('status', 'not in', endedStatuses)
      .where('ticket', 'is not', null)
      .where(sql<boolean>`(${own} OR ${partsOfCards(feed.extension)})`)
      .orderBy('id')
      .limit(unendedLimit)
      .execute(),
  );
}

/**
 * Matches, in SQL, the part runs of a change whose planning run is a run of a card on the mount, in a project the mount feeds: a part runs in another project under its own trigger key, a retry of it too, so only the planning run it keeps in its input names the card.
 * @param extension The mount.
 * @returns The condition on runs.
 */
function partsOfCards(extension: string): RawBuilder<boolean> {
  return sql<boolean>`(runs.input->'part'->>'of' IS NOT NULL AND EXISTS (SELECT 1 FROM runs planner WHERE planner.id::text = runs.input->'part'->>'of' AND planner.ticket = runs.ticket AND ${fedBy('planner', mountProjects(extension))} AND ${ofCards(extension, 'planner')}))`;
}

/**
 * Lists, in SQL, the projects with a live feed on a mount.
 * @param extension The mount.
 * @returns The query.
 */
function mountProjects(extension: string): RawBuilder<string> {
  return sql<string>`SELECT project_id FROM feeds WHERE extension = ${extension} AND archived_at IS NULL`;
}

/**
 * The most cards one poll reads by id besides the feed's filters.
 * shortcut: past 200 unended runs on one mount, the cards of the oldest runs are not read by id; page the ids if a mount ever holds more at once. The newest runs come first, an order a run's progress never changes, so the set, and the cursor keyed by it, stays put between polls.
 */
const watchedLimit = 200;

/**
 * Reads the cards of the mount that unended EDGAR runs work on or wait on: the cards the mount's runs and their retries were started by, the part runs of their changes included, in every project with a feed on it and every project a card was moved to under one of those feeds, and the cards runs filed on it as a tracker; each poll reads them by id, so a card handed to a person, or filed without the feed's label, stays heard while its run lives.
 * @param database The typed database.
 * @param extension The polled feed's mount.
 * @returns The cards' ids, or the database failure.
 */
export async function watchedCards(
  database: Database,
  extension: string,
): Promise<Result<readonly UpstreamId[], DatabaseFailure>> {
  const started = sql<boolean>`((${ofCards(extension)} AND ${fedBy('runs', mountProjects(extension))}) OR ${partsOfCards(extension)})`;
  const filed = sql<boolean>`(runs.settings->>'tracker' = ${extension} AND runs.settings->>'card' IS NOT NULL)`;
  const card = sql<string>`CASE WHEN ${started} THEN runs.ticket ELSE runs.settings->>'card' END`;
  const rows = await read(database, (open) =>
    open
      .selectFrom('runs')
      .select(card.as('card'))
      .where('status', 'not in', endedStatuses)
      .where(sql<boolean>`(${started} OR ${filed})`)
      .groupBy(sql`1`)
      .orderBy(sql`max(runs.created_at)`, 'desc')
      .orderBy(sql`1`)
      .limit(watchedLimit)
      .execute(),
  );
  if (!rows.ok) return rows;
  return ok(rows.value.flatMap((row) => (row.card === null ? [] : [upstreamId.parse(row.card)])));
}

/**
 * Cancels each run whose card left Edgar, in one transaction: when a person took the card, its thread hears who, keyed as the run's ending, so the cancel adds no second line that it was cancelled; when no person holds it, the cancel tells the thread itself; a running run is asked to stop at its next check; a run that ended since it was read is left alone.
 * @param database The typed database.
 * @param feed The polled feed.
 * @param taken Each run and the person who took its card, if any.
 * @param release The release that writes.
 * @returns Nothing, or the database failure.
 */
async function endTaken(
  database: Database,
  feed: CheckedFeed,
  taken: readonly (Taken & { readonly run: RunId })[],
  release: string,
): Promise<Result<void, DatabaseFailure>> {
  const by = { kind: 'feeder', id: feed.name } as const;
  return transaction(database, async (open) => {
    for (const each of taken) {
      const unended = await open
        .selectFrom('runs')
        .select('id')
        .where('id', '=', each.run)
        .where('status', 'not in', endedStatuses)
        .forUpdate()
        .executeTakeFirst();
      if (unended === undefined) continue;
      if (each.by !== undefined) {
        const key = await stopKey(open, each.run, 'ended');
        await followThread(open, each.run, key, { kind: 'taken', by: each.by });
      }
      const reason = each.by === undefined ? leftReason : takenReason;
      const cancelled = await cancelRun(open, each.run, by, release, { reason });
      if (!cancelled.ok) throw new Error(`run ${each.run} of a taken card could not be cancelled`);
    }
    return ok(undefined);
  });
}

/**
 * Reads who Edgar itself handed each run's card to, from the card's owed status of the mount, which carries the hand-over in the same write, when a run of the same retry chain owed it: one query follows each run's chain up to its first run and down to every retry of that, so a retry counts the hand-over of the run it retries, and a hand-over a run of another chain left never counts. A hand back to Edgar that holds only while the member still has the card counts as handed to that member until it lands.
 * @param database The typed database.
 * @param extension The mount.
 * @param runs The runs.
 * @returns Who each run's chain handed its card to, by run, or the database failure.
 */
async function handedCards(
  database: Database,
  extension: string,
  runs: readonly RunId[],
): Promise<Result<ReadonlyMap<string, Handed>, DatabaseFailure>> {
  const rows = await read(database, (open) =>
    sql<{ readonly run: string; readonly desired: unknown }>`
      WITH RECURSIVE up (start, ticket, id, retry_of, depth) AS (
        SELECT id, ticket, id, retry_of, 0 FROM runs WHERE id = ANY(${runs}::uuid[])
        UNION ALL
        SELECT up.start, up.ticket, runs.id, runs.retry_of, up.depth + 1
        FROM runs JOIN up ON runs.id = up.retry_of
        WHERE up.depth < ${retryDepth}
      ),
      first AS (SELECT DISTINCT ON (start) start, ticket, id FROM up ORDER BY start, depth DESC),
      down (start, ticket, id, depth) AS (
        SELECT start, ticket, id, 0 FROM first
        UNION ALL
        SELECT down.start, down.ticket, runs.id, down.depth + 1
        FROM runs JOIN down ON runs.retry_of = down.id
        WHERE down.depth < ${retryDepth}
      )
      SELECT down.start::text AS run, owed_writes.desired
      FROM down JOIN owed_writes ON owed_writes.run_id = down.id AND owed_writes.target = down.ticket
      WHERE owed_writes.extension = ${extension} AND owed_writes.slot = 'status'`.execute(open),
  );
  if (!rows.ok) return rows;
  const handed = new Map<string, Handed>();
  for (const row of rows.value.rows) {
    const to = handedOf(row.desired);
    if (to !== undefined) handed.set(row.run, to);
  }
  return ok(handed);
}

/**
 * Reads who an owed status hands its card to, as a run's hand-over counts: a member by their email, lowercased, also while a hand back to Edgar has not landed, or nobody.
 * @param desired The owed status's desired value.
 * @returns Who it hands the card to, or undefined when it hands it to nobody in particular.
 */
function handedOf(desired: unknown): Handed | undefined {
  const assignee = handOverOf(desired);
  if (assignee?.kind === 'nobody') return { kind: 'nobody' };
  if (assignee?.kind === 'person' || assignee?.kind === 'back')
    return { kind: 'person', email: assignee.email.toLowerCase() };
  return undefined;
}

/**
 * Tells whether a card Edgar filed is still Edgar's, as the tracker told who had it: assigned to Edgar, or held by the person, or nobody, that the card's owed status, which only the card's own runs write, last handed it to; a card held by anyone else is not.
 * @param open The transaction.
 * @param card The tracker mount and the filed card's id there.
 * @param holder Who had the card.
 * @returns True when the card is Edgar's.
 */
export async function filedEdgars(
  open: DatabaseTransaction,
  card: { readonly tracker: string; readonly id: string },
  holder: Assignee,
): Promise<boolean> {
  if (holder.kind === 'edgar') return true;
  const owed = await open
    .selectFrom('owed_writes')
    .select('desired')
    .where('extension', '=', card.tracker)
    .where('target', '=', card.id)
    .where('slot', '=', 'status')
    .executeTakeFirst();
  return takenFrom(holder, handedOf(owed?.desired)) === undefined;
}

/**
 * Tells whether a card is not Edgar's: it is Edgar's while it is assigned to Edgar, or held by the person, or by nobody, that a run of its retry chain itself handed it to; any other holder is not. A card the tracker does not find tells nothing, as a tracker that cannot answer does, so a lost access never ends runs.
 * @param assignee Who has the card now, undefined when the tracker did not find it.
 * @param handed Who a run of the chain handed the card to, if any.
 * @returns Who took it, or undefined when the card is Edgar's.
 */
function takenFrom(assignee: Assignee | undefined, handed: Handed | undefined): Taken | undefined {
  if (assignee === undefined) return undefined;
  switch (assignee.kind) {
    case 'edgar':
      return undefined;
    case 'nobody':
      return handed?.kind === 'nobody' ? undefined : { by: undefined };
    case 'person': {
      const email = assignee.person.email?.toLowerCase();
      const ours = handed?.kind === 'person' && handed.email === email;
      return ours ? undefined : { by: assignee.person };
    }
    default:
      assignee satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Asks the feeder who has the cards of the unended runs, the part runs of a change across repositories included, and ends the runs of the cards that are not Edgar's, whether they are pending, running or waiting, a part's merge wait too: a card a person holds, or nobody holds, unless a run of the same retry chain, for a part the chain of the run that planned the change, handed it to them. A card assigned to Edgar, and a card the tracker does not find, is left alone, and a feeder that cannot tell is not asked.
 * @param database The typed database.
 * @param feed The polled feed.
 * @param feeder The feed's feeder.
 * @param options The release that writes, the timeout and the stop signal.
 * @returns Nothing, or the failure of the feeder's call or of the database.
 */
export async function endTakenRuns(
  database: Database,
  feed: CheckedFeed,
  feeder: Feeder | undefined,
  options: {
    readonly release: string;
    readonly timeoutSeconds: number;
    readonly signal: AbortSignal;
  },
): Promise<Result<void, ProviderError | DatabaseFailure>> {
  if (feeder?.assignees === undefined) return ok(undefined);
  const unended = await unendedRuns(database, feed);
  if (!unended.ok) return unended;
  const runs = unended.value.flatMap((run) => {
    if (run.ticket === null) return [];
    const planner = runId.safeParse(run.planner).data;
    const own = runId.parse(run.id);
    return [{ run: own, chain: planner ?? own, ticket: upstreamId.parse(run.ticket) }];
  });
  if (runs.length === 0) return ok(undefined);
  const signal = inBackground(options.signal, AbortSignal.timeout(options.timeoutSeconds * 1000));
  const tickets = [...new Set(runs.map((each) => each.ticket))];
  const assigned = await feeder.assignees(tickets, signal);
  if (!assigned.ok) return assigned;
  const handed = await handedCards(database, feed.extension, [
    ...new Set(runs.map((each) => each.chain)),
  ]);
  if (!handed.ok) return handed;
  const taken = runs.flatMap((each) => {
    const left = takenFrom(assigned.value.get(each.ticket), handed.value.get(each.chain));
    return left === undefined ? [] : [{ run: each.run, by: left.by }];
  });
  return taken.length === 0 ? ok(undefined) : endTaken(database, feed, taken, options.release);
}

/** The feeders of the mounts Edgar feeds from, by mount id; only those that tell who has a card are asked. */
type CardFeeders = ReadonlyMap<string, { readonly feeder: Feeder }>;

/** What the write check needs: the database, the release that writes, and the feeders of the mounts Edgar feeds from. */
interface HeldCheck {
  readonly database: Database;
  readonly release: string;
  readonly feeders: CardFeeders;
}

/** A run's card on a mount: the run, the mount and the card's id there. */
interface RunCard {
  readonly run: RunId;
  readonly extension: string;
  readonly card: string;
}

/**
 * Reads whether a card is the run's own card of the mount: the run was started by the card, or is a retry of a run of it, and its ticket is the card; a card the run filed, and the card of an answer or a revision run, is not.
 * @param database The typed database.
 * @param card The run, the mount and the card.
 * @returns The feed the run came from, null when its settings name none, undefined when it is not the run's own card, or the database failure.
 */
async function ownCard(
  database: Database,
  card: RunCard,
): Promise<Result<{ readonly feed: string | null } | undefined, DatabaseFailure>> {
  return read(database, (open) =>
    open
      .selectFrom('runs')
      .select(sql<string | null>`settings->>'feed'`.as('feed'))
      .where('id', '=', card.run)
      .where('ticket', '=', card.card)
      .where(ofCards(card.extension))
      .executeTakeFirst(),
  );
}

/**
 * Reads whether a run's own card is not Edgar's now, by asking the mount's feeder who has it.
 * @param database The typed database.
 * @param feeders The feeders by mount id.
 * @param card The run, the mount and the card.
 * @param signal Cancels the feeder's call.
 * @returns The run's feed and who took the card, undefined when the card is Edgar's, is not the run's own card, or its feeder cannot tell; or the feeder's failure, marked unsent, or the database failure.
 */
async function takenCard(
  database: Database,
  feeders: CardFeeders,
  card: RunCard,
  signal: AbortSignal,
): Promise<
  Result<(Taken & { readonly feed: string }) | undefined, ProviderError | DatabaseFailure>
> {
  const assignees = feeders.get(card.extension)?.feeder.assignees;
  if (assignees === undefined) return ok(undefined);
  const own = await ownCard(database, card);
  if (!own.ok) return own;
  if (own.value === undefined) return ok(undefined);
  const id = upstreamId.parse(card.card);
  const assigned = await assignees([id], signal);
  if (!assigned.ok) return err({ ...assigned.error, progress: 'not_sent' });
  const assignee = assigned.value.get(id);
  if (assignee?.kind === 'edgar') return ok(undefined);
  const handed = await handedCards(database, card.extension, [card.run]);
  if (!handed.ok) return handed;
  const taken = takenFrom(assignee, handed.value.get(card.run));
  return ok(taken === undefined ? undefined : { ...taken, feed: own.value.feed ?? card.extension });
}

/**
 * Reads whether the card a run works on is not Edgar's now, through the feeder of the mount the card came from, so a retry never starts on a card Edgar no longer holds: it is Edgar's while assigned to Edgar, or held by the person or nobody a run of the run's retry chain handed it to.
 * @param database The typed database.
 * @param feeders The feeders by mount id.
 * @param run The run and its ticket.
 * @param run.id The run.
 * @param run.ticket The card the run works on, null for a run of no card.
 * @param signal Cancels the feeder's call.
 * @returns Whether the card is not Edgar's, false for a run of no card a feeder can tell about, or the feeder's failure or the database failure.
 */
export async function notEdgars(
  database: Database,
  feeders: CardFeeders,
  run: { readonly id: RunId; readonly ticket: string | null },
  signal: AbortSignal,
): Promise<Result<boolean, ProviderError | DatabaseFailure>> {
  const card = run.ticket;
  if (card === null) return ok(false);
  for (const extension of feeders.keys()) {
    const taken = await takenCard(database, feeders, { run: run.id, extension, card }, signal);
    if (!taken.ok) return taken;
    if (taken.value !== undefined) return ok(true);
  }
  return ok(false);
}

/**
 * Checks a run's card before each write to it on a mount Edgar feeds from: when the card is not Edgar's, the write is not sent, its skip is noted on the run's journal, the run ends as its card left Edgar, and the write counts as done so it is never sent again. A card is Edgar's while it is assigned to Edgar, or held by the person or nobody a run of the run's retry chain handed it to. A new card, and a write to any card other than the run's own, goes as it is. A failed read of who holds the card fails the write unsent, so the drain tries it again later and never posts blindly.
 * @param target The owed-write target.
 * @param check The database, the release that writes, and the feeders by mount id.
 * @returns The same target, checking each write to a run's own card.
 */
export function heldCards(target: OwedTarget, check: HeldCheck): OwedTarget {
  const noted = journalSkips(check.database);
  return {
    find: async (write, signal) => target.find(write, signal),
    ...(target.own === undefined ? {} : { own: target.own }),
    write: async (write, signal) => {
      const run = write.runId;
      if (run === null || write.slot === 'file') return target.write(write, signal);
      const card = { run, extension: write.extension, card: write.target };
      const taken = await takenCard(check.database, check.feeders, card, signal);
      if (!taken.ok) return taken;
      if (taken.value === undefined) return target.write(write, signal);
      const told = await noted(write, heldReason);
      if (!told.ok) return err(unnoted);
      const feed = { extension: write.extension, name: taken.value.feed };
      const left = [{ run, by: taken.value.by }];
      const ended = await endTaken(check.database, feed, left, check.release);
      return ended.ok ? ok(undefined) : ended;
    },
  };
}
