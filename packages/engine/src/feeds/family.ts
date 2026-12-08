import { runId, type FeedItem, type ProjectId, type RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';
import { runMoves } from '../machine/run';
import { cancelRun, type Canceller } from '../store/cancel';
import { notReplay } from '../store/replay';
import { pullSignal } from '../store/signals';
import { sameText } from './text';
import { machineWritten } from './trust';
import { fedBy } from './moves';

/** The runs a family holds: those its card started, by the card's trigger key and its numbered runs, or, for a sighting with a fingerprint, those of the mount whose item had that fingerprint. */
export type Family =
  | { readonly key: string; readonly ticket: string }
  | { readonly extension: string; readonly fingerprint: string };

const repeatInfix = ':recurrence:';
const repeatNumber = /:recurrence:(\d+)$/;

/**
 * The trigger key of a card's next run after its first: the card's key and the run's number, the one scheme recurrences and runs of a card that came back share.
 * @param key The card's trigger key.
 * @param n The run's number, from 1.
 * @returns The trigger key.
 */
export function repeatKey(key: string, n: number): string {
  return `${key}${repeatInfix}${n}`;
}

/**
 * Matches the runs a card started: its own trigger key and each numbered run after it.
 * @param column The trigger key column, such as runs.trigger_key.
 * @param key The card's trigger key, as text or as an expression.
 * @returns The condition.
 */
export function startedBy(column: string, key: string | RawBuilder<string>): RawBuilder<boolean> {
  const trigger = sql.ref(column);
  const text = typeof key === 'string' ? sql<string>`${key}::text` : key;
  return sql<boolean>`(${trigger} = ${text} OR starts_with(${trigger}, (${text}) || ${repeatInfix}))`;
}

/**
 * Matches the runs of a mount's cards by the card each run's ticket names: the runs that card started, and the retries of a run of it, whose trigger keys are their own; never a retry of a ticket the mount did not start, and never a replay, which is no run of its card.
 * @param extension The mount the cards' runs are keyed by.
 * @param alias The name the query gives the runs table.
 * @returns The condition on runs.
 */
export function ofCards(extension: string, alias = 'runs'): RawBuilder<boolean> {
  const column = (name: string): RawBuilder<unknown> => sql.ref(`${alias}.${name}`);
  const key = sql<string>`${`${extension}:`} || ${column('ticket')}`;
  return sql<boolean>`(${notReplay(alias)} AND (${startedBy(`${alias}.trigger_key`, key)} OR (${column('retry_of')} IS NOT NULL AND EXISTS (SELECT 1 FROM runs card WHERE card.project_id = ${column('project_id')} AND card.ticket = ${column('ticket')} AND card.trigger_key = ${key}))))`;
}

/**
 * Matches the runs whose card Edgar filed on a tracker, by the tracker mount and the card's id there that the run's settings keep; never a run of a card its item named, which is a person's own card, so a comment on it neither answers nor starts such a run.
 * @param tracker The tracker mount.
 * @param card The filed card's id on that mount.
 * @returns The condition on runs.
 */
export function filedCard(tracker: string, card: string): RawBuilder<boolean> {
  return sql<boolean>`(runs.settings->>'tracker' = ${tracker} AND runs.settings->>'card' = ${card} AND NOT (runs.settings ? 'named'))`;
}

/**
 * The number of a family's next run: one past the highest its runs used, so its trigger key stays unique.
 * @param runs The family's runs.
 * @returns The number.
 */
export function nextNumber(runs: readonly { readonly trigger_key: string }[]): number {
  const used = runs.map((run) => Number(repeatNumber.exec(run.trigger_key)?.[1] ?? 0));
  return Math.max(0, ...used) + 1;
}

/** A retry whose retried run the retention purge deleted, which leaves its trigger key and clears its link: it stands as a root of its card's family, so what it decided still holds once the run it retried is gone. */
const orphaned = sql<boolean>`(retry_of IS NULL AND starts_with(trigger_key, 'retry:'))`;

/**
 * Matches the runs that root a family: those its trigger key started for its card, or those of its fingerprint its mount started; and, for either, a retry the purge left without the run it retried.
 * @param family The trigger key and card, or the mount and fingerprint.
 * @returns The condition.
 */
function rootOf(family: Family): RawBuilder<boolean> {
  if ('key' in family)
    return sql<boolean>`(ticket = ${family.ticket} AND (${startedBy('trigger_key', family.key)} OR ${orphaned}))`;
  const started = sql<boolean>`(input->'item'->>'fingerprint' = ${family.fingerprint} AND starts_with(trigger_key, ${`${family.extension}:`}))`;
  return sql<boolean>`(${started} OR (coalesce(input->'item', input->'input'->'item')->>'fingerprint' = ${family.fingerprint} AND ${orphaned}))`;
}

/**
 * Reads a family's runs, newest first: the runs its trigger key or fingerprint names, and every retry of them down the retry chain, since a retry copies the run's card under a trigger key of its own. A retry whose retried run the retention purge deleted is found by its own card or fingerprint, so its decision outlives the run it retried. A replay, and a retry of one, is never in the family: it neither holds nor ends the card's real runs.
 * @param open The transaction.
 * @param family The trigger key, or the mount and fingerprint.
 * @param project The project whose runs count, with the runs moved out of it under one of its feeds, or undefined on a mount several projects share.
 * @returns The runs.
 */
export async function familyRuns(
  open: DatabaseTransaction,
  family: Family,
  project: ProjectId | undefined,
) {
  return open
    .withRecursive('family(id)', (creator) => {
      const named = creator.selectFrom('runs').select('id').where(rootOf(family));
      const roots = project === undefined ? named : named.where(fedBy('runs', project));
      return roots.union(
        creator
          .selectFrom('runs')
          .innerJoin('family', 'family.id', 'runs.retry_of')
          .select('runs.id'),
      );
    })
    .selectFrom('runs')
    .select([
      'id',
      'status',
      'ticket',
      'settings',
      'trigger_key',
      'retry_of',
      'created_at',
      'finished_at',
    ])
    .select(sql<string | null>`input->'item'->>'title'`.as('title'))
    .select(sql<string | null>`input->'item'->>'body'`.as('body'))
    .select(sql<string | null>`input->'item'->>'request'`.as('request'))
    .select(sql<string | null>`failure->>'code'`.as('code'))
    .select(sql<string | null>`failure->>'message'`.as('said'))
    .where('id', 'in', (creator) => creator.selectFrom('family').select('family.id'))
    .where(notReplay('runs'))
    .orderBy('created_at', 'desc')
    .execute();
}

/**
 * Finds the run that holds the card a run works on: the first of its retry chain, since a retry from a later stage starts from that stage's own state, not the card the chain began with.
 * @param runs The family's runs, which hold every run of the chain.
 * @param run The run, a retry or not.
 * @returns The first run of the chain, or the run itself when it retries none of them.
 */
function firstOf<Run extends { readonly id: string; readonly retry_of: string | null }>(
  runs: readonly Run[],
  run: Run,
): Run {
  const before = runs.find((candidate) => candidate.id === run.retry_of);
  return before === undefined ? run : firstOf(runs, before);
}

/** How many days the ended run of a machine-written card holds before the same card, with the same text, is worked once more. */
const recheckDays = 30;

/**
 * Tells whether a machine-written card whose newest run ended is worked once more with the same text: that run ended more than `recheckDays` days ago, and fewer than two runs of the card worked this text, so the same facts are checked again once and never twice.
 * @param ended When the newest run ended, or null while it has not.
 * @param worked How many runs of the card worked this same text.
 * @param now The time now.
 * @returns True when it is worked once more.
 */
export function stale(ended: Date | null, worked: number, now: Date): boolean {
  return ended !== null && worked < 2 && now.getTime() - ended.getTime() > recheckDays * 86_400_000;
}

/**
 * Counts the runs of a family that worked a text: the runs its feeds started, not the retries a person asked for.
 * @param runs The family's runs.
 * @param text The card's title and body, cleaned; with neither, every run the feeds started, as for a sighting, whose fingerprint is its facts.
 * @returns How many.
 */
export function workedText(
  runs: readonly {
    readonly trigger_key: string;
    readonly retry_of: string | null;
    readonly title: string | null;
    readonly body: string | null;
  }[],
  text: { readonly title: string; readonly body: string } | undefined,
): number {
  return runs.filter(
    (run) =>
      run.retry_of === null &&
      !run.trigger_key.startsWith('retry:') &&
      (text === undefined || sameText(run, text)),
  ).length;
}

/** What a new open version of a card that already ran means: the card's newest run takes it, or the card came back after that run finished, so run `n` of its family starts. */
type Again =
  | { readonly kind: 'newest'; readonly run: RunId }
  | { readonly kind: 'again'; readonly n: number };

/** The feed that stored the version, the mount its card's runs are keyed by, and the project that runs it. */
interface AgainFeed {
  readonly storedBy: string;
  readonly extension: string;
  readonly projectId: ProjectId;
}

/** The parts of a version that tell whether a card came back: its id, its cleaned text, whether it is assigned to Edgar, and the request that asked for it, if its feeder names one. */
type Version = Pick<
  FeedItem,
  'upstreamId' | 'assignedToEdgar' | 'request' | 'author' | 'handedAt'
> & {
  readonly title: string;
  readonly body: string;
};

/**
 * Decides what a new open version of a card means once the card has a run: when its newest run, retries counted, finished, and the version names a request other than the one that run works on, or names none and a person handed the card to Edgar after that run ended, or its title or text differs from the card that run works on, or since that run started a version of it was closed, or was not assigned to Edgar while this one is, or a machine-written card's same text is due for its one recheck (`stale`), the next run of the card starts; otherwise the newest run takes the version, so Edgar's own comments and labels after a run start nothing.
 * A version that shows the card with the person who asked for that run, received while the run worked on it, is the run's own hand-over, not the card leaving: a feed that reads only the cards assigned to Edgar still reads one its live run handed to a person, and that hand-over and its hand-back never start the next run, while another person's take, whether it ended the run or not, does.
 * @param open The page's transaction.
 * @param feed The feed that stored the version, the card's mount and the project that runs it.
 * @param item The version, its text cleaned as a run's input keeps it.
 * @returns The run that takes the version or the number of the next run, or undefined when the card never ran.
 */
export async function againOf(
  open: DatabaseTransaction,
  feed: AgainFeed,
  item: Version,
): Promise<Again | undefined> {
  const family = { key: `${feed.extension}:${item.upstreamId}`, ticket: item.upstreamId };
  const runs = await familyRuns(open, family, feed.projectId);
  const newest = runs[0];
  if (newest === undefined) return undefined;
  const stays = { kind: 'newest', run: runId.parse(newest.id) } as const;
  if (runMoves[newest.status].length > 0) return stays;
  const again: Again = { kind: 'again', n: nextNumber(runs) };
  const worked = firstOf(runs, newest);
  if (item.request !== undefined) return worked.request === item.request ? stays : again;
  if (item.assignedToEdgar === true && handedAfter(item, newest.finished_at)) return again;
  const edited = !sameText(worked, item);
  if (edited || (await leftSince(open, feed.storedBy, item, newest))) return again;
  if (!machineWritten(item)) return stays;
  return stale(newest.finished_at, workedText(runs, item), new Date()) ? again : stays;
}

/**
 * Whether a person handed a card to Edgar after its newest run ended; a hand-over while that run went on, such as an answer to its question, is that run's own business.
 * @param item The version, with when a person last handed the card to Edgar, if the feeder tells.
 * @param finished When the card's newest run ended.
 * @returns Whether the hand-over is newer than the run's end.
 */
function handedAfter(item: Version, finished: Date | null): boolean {
  if (item.handedAt === undefined || finished === null) return false;
  return Date.parse(item.handedAt) > finished.getTime();
}

/** What the journal keeps as the reason a run waiting on a person ended when its card named a new request. */
const supersededReason = 'Superseded by a new request.';

/**
 * Whether a version that names a request waits for its card's newest run, retries counted, to end: it is open and that run still moves, so the version is not stored and the feeder offers it again on a later poll. A run that waits on a person for an older request ends cancelled instead, in this transaction, since its question is about what the new request replaced, so the version is stored and starts the next run, unless it still watches the pull request it opened, as one whose held draft asks, which waits as the merge wait does; a version that names no request never waits and ends nothing.
 * @param open The page's transaction.
 * @param feed The card's mount, the project whose runs count, or undefined on a mount several projects share, and the feed's name and release, which cancel a superseded run.
 * @param item The version.
 * @returns Whether it waits.
 */
export async function waits(
  open: DatabaseTransaction,
  feed: {
    readonly extension: string;
    readonly projectId: ProjectId | undefined;
    readonly name: string;
    readonly release: string;
  },
  item: Pick<FeedItem, 'upstreamId' | 'state' | 'request'>,
): Promise<boolean> {
  if (item.request === undefined || item.state !== 'open') return false;
  const family = { key: `${feed.extension}:${item.upstreamId}`, ticket: item.upstreamId };
  const runs = await familyRuns(open, family, feed.projectId);
  const newest = runs[0];
  if (newest === undefined || runMoves[newest.status].length === 0) return false;
  if (firstOf(runs, newest).request === item.request) return true;
  const locked = await open
    .selectFrom('runs')
    .select(['status', 'waiting_on', 'wait_signal'])
    .where('id', '=', newest.id)
    .forUpdate()
    .executeTakeFirstOrThrow();
  if (locked.status !== 'waiting' || locked.waiting_on !== 'person') return true;
  if (locked.wait_signal === pullSignal) return true;
  const by: Canceller = { kind: 'feeder', id: feed.name };
  const run = runId.parse(newest.id);
  const ended = await cancelRun(open, run, by, feed.release, { reason: supersededReason });
  if (!ended.ok) throw new Error(`run ${run} of a superseded request could not be cancelled`);
  return false;
}

/**
 * Whether a card left Edgar since its newest run started: a version of it stored since then was closed, or was not assigned to Edgar while the new one is, unless that version was the run's own hand-over, assigned to the member who asked for the run and received before the run ended; versions that name no assignee are never taken for a hand-over.
 * @param open The page's transaction.
 * @param stored The feed that stores the card's versions.
 * @param item The new version.
 * @param run The card's newest run: its id and when it started.
 * @returns Whether it left.
 */
export async function leftSince(
  open: DatabaseTransaction,
  stored: string,
  item: Version,
  run: { readonly id: string; readonly created_at: Date },
): Promise<boolean> {
  const handed = sql<boolean>`EXISTS (SELECT 1 FROM runs JOIN members ON members.id = runs.requested_by WHERE runs.id = ${run.id} AND lower(members.email) = feed_items.assignee_email AND feed_items.received_at <= coalesce(runs.finished_at, 'infinity'))`;
  const left = await open
    .selectFrom('feed_items')
    .select('id')
    .where('feed_id', '=', stored)
    .where('upstream_id', '=', item.upstreamId)
    .where('received_at', '>', run.created_at)
    .where((where) =>
      where.or([
        where('state', 'in', ['closed', 'merged']),
        ...(item.assignedToEdgar === true
          ? [where.and([where('assigned_to_edgar', '=', false), where.not(handed)])]
          : []),
      ]),
    )
    .limit(1)
    .executeTakeFirst();
  return left !== undefined;
}
