import {
  ok,
  runId,
  upstreamId,
  type Feeder,
  type NoticePerson,
  type ProviderError,
  type Result,
  type RunId,
} from '@edgar/core';
import { read, transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { sql } from 'kysely';
import { followThread } from '../delivery/notify';
import { cancelRun } from '../store/cancel';
import { startedBy } from './family';

/** What the journal keeps as the reason a run was cancelled when a person took its card. */
const takenReason = 'A person took the card.';

/**
 * The most waiting runs one tick asks about.
 * shortcut: the oldest 200 runs only, page through them when a mount has more runs waiting on people at once.
 */
const waitingLimit = 200;

/** The feed whose mount is checked: its mount and its name, which cancels as the feeder. */
interface CheckedFeed {
  readonly extension: string;
  readonly name: string;
}

/**
 * Reads the unfinished runs that wait on a person for a card of the mount, in every project with a feed on it: the runs the card started and the retries of a run of the card, never a retry of a ticket the mount did not start, which its feeder would not know.
 * @param database The typed database.
 * @param feed The polled feed.
 * @returns Each run with its card, or the database failure.
 */
async function waitingRuns(
  database: Database,
  feed: CheckedFeed,
): Promise<
  Result<readonly { readonly id: string; readonly ticket: string | null }[], DatabaseFailure>
> {
  return read(database, (open) =>
    open
      .selectFrom('runs')
      .select(['id', 'ticket'])
      .where('status', '=', 'waiting')
      .where('waiting_on', '=', 'person')
      .where('ticket', 'is not', null)
      .where('project_id', 'in', (feeds) =>
        feeds
          .selectFrom('feeds')
          .select('project_id')
          .where('extension', '=', feed.extension)
          .where('archived_at', 'is', null),
      )
      .where((where) =>
        where.or([
          startedBy('trigger_key', sql<string>`${`${feed.extension}:`} || runs.ticket`),
          where.and([
            where('retry_of', 'is not', null),
            sql<boolean>`EXISTS (SELECT 1 FROM runs card WHERE card.project_id = runs.project_id AND card.ticket = runs.ticket AND card.trigger_key = ${`${feed.extension}:`} || runs.ticket)`,
          ]),
        ]),
      )
      .orderBy('id')
      .limit(waitingLimit)
      .execute(),
  );
}

/**
 * Tells each thread that a person took its card and cancels its run, in one transaction; the taken update is keyed as the run's ending, so the cancel adds no second line that it was cancelled; a run that stopped waiting on a person since it was read is left alone.
 * @param database The typed database.
 * @param feed The polled feed.
 * @param taken Each run and the person who took its card.
 * @param release The release that writes.
 * @returns Nothing, or the database failure.
 */
async function endTaken(
  database: Database,
  feed: CheckedFeed,
  taken: readonly { readonly run: RunId; readonly by: NoticePerson }[],
  release: string,
): Promise<Result<void, DatabaseFailure>> {
  const by = { kind: 'feeder', id: feed.name } as const;
  return transaction(database, async (open) => {
    for (const each of taken) {
      const waiting = await open
        .selectFrom('runs')
        .select('id')
        .where('id', '=', each.run)
        .where('waiting_on', '=', 'person')
        .forUpdate()
        .executeTakeFirst();
      if (waiting === undefined) continue;
      await followThread(open, each.run, `${each.run}:ended`, { kind: 'taken', by: each.by });
      const cancelled = await cancelRun(open, each.run, by, release, takenReason);
      if (!cancelled.ok) throw new Error(`run ${each.run} of a taken card could not be cancelled`);
    }
    return ok(undefined);
  });
}

/**
 * Asks the feeder who has the cards whose runs wait on a person, and ends the runs of the cards a person took; a card still with Edgar, with nobody, or not found is left alone, and a feeder that cannot tell is not asked.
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
  const waiting = await waitingRuns(database, feed);
  if (!waiting.ok) return waiting;
  const runs = waiting.value.flatMap((run) =>
    run.ticket === null ? [] : [{ run: runId.parse(run.id), ticket: upstreamId.parse(run.ticket) }],
  );
  if (runs.length === 0) return ok(undefined);
  const signal = AbortSignal.any([
    options.signal,
    AbortSignal.timeout(options.timeoutSeconds * 1000),
  ]);
  const tickets = [...new Set(runs.map((each) => each.ticket))];
  const assigned = await feeder.assignees(tickets, signal);
  if (!assigned.ok) return assigned;
  const taken = runs.flatMap((each) => {
    const assignee = assigned.value.get(each.ticket);
    return assignee?.kind === 'person' ? [{ run: each.run, by: assignee.person }] : [];
  });
  return taken.length === 0 ? ok(undefined) : endTaken(database, feed, taken, options.release);
}
