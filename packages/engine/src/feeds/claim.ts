import { ok, type Result } from '@edgar/core';
import {
  jsonb,
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
  type JsonValue,
} from '@edgar/database';
import { sql } from 'kysely';
import { enqueueHealth } from '../delivery/notify';
import { failureJson, type FailureFacts } from '../store/guard';
import { leadOf, type Routing } from './routes';
import type { PollOptions, PollTally } from './types';

interface ClaimRow {
  readonly feed_id: string;
  readonly position: string | null;
  readonly version: number;
  readonly failures: number;
  readonly project_id: string;
  readonly extension: string;
  readonly name: string;
  readonly settings: unknown;
  readonly poll_seconds: number;
  readonly slug: string;
  readonly created_at: Date;
}

const backoffCapSeconds = 3600;
/**
 * How long a claimed feed stays out of other pollers' reach: every page of the tick at its full timeout.
 * @param options The page bound and the timeout.
 * @returns The lease in seconds.
 */
export function leaseSeconds(options: PollOptions): number {
  return options.maxPages * options.timeoutSeconds;
}

/**
 * Claims the feed due longest, pushing its due time forward by the tick's lease before any vendor call, so one worker polls a feed at a time; correctness still comes from the cursor's compare-and-swap. A mount several projects share is polled only by its lead project's feed, so the vendor is read once per interval.
 * @param open The claim's transaction.
 * @param options The feeders and workflows this release serves; feeds needing others are left alone.
 * @returns The claimed feed row, or undefined when nothing is due.
 */
export async function claimFeed(
  open: DatabaseTransaction,
  options: PollOptions,
): Promise<ClaimRow | undefined> {
  const extensions = [...options.feeders.keys()];
  const workflows = options.workflows.map((workflow) => workflow.name);
  const shared = [...(options.routes ?? new Map<string, Routing>())];
  const mounts = shared.map(([mount]) => mount);
  const leads = shared.map(([, routing]) => leadOf(routing) ?? '');
  const claimed = await sql<ClaimRow>`
    UPDATE cursors c SET due_at = now() + make_interval(secs => ${leaseSeconds(options)})
    FROM feeds f, projects p, (
      SELECT k.feed_id FROM cursors k
      JOIN feeds e ON e.id = k.feed_id
      JOIN projects q ON q.id = e.project_id
      WHERE k.due_at <= now() AND e.archived_at IS NULL AND e.status = 'active' AND q.archived_at IS NULL
        AND e.extension = ANY(${extensions}::text[]) AND e.settings->>'workflow' = ANY(${workflows}::text[])
        AND NOT EXISTS (SELECT 1 FROM unnest(${mounts}::text[], ${leads}::text[]) AS s(mount, lead) WHERE s.mount = e.extension AND s.lead <> q.slug)
      ORDER BY k.due_at, k.feed_id
      LIMIT 1
      FOR UPDATE OF k SKIP LOCKED
    ) next
    WHERE c.feed_id = next.feed_id AND f.id = c.feed_id AND p.id = f.project_id
    RETURNING c.feed_id, c.position, c.version, c.failures, f.project_id, f.extension, f.name, f.settings, f.poll_seconds, p.slug, f.created_at`.execute(
    open,
  );
  return claimed.rows[0];
}

/**
 * Turns failure facts into a cursor's last failure, stamped with the database's time, so an Admin sees when it happened.
 * @param failure What failed.
 * @returns The stored JSON.
 */
export function stampedFailure(failure: FailureFacts) {
  return sql<JsonValue>`${jsonb(failureJson(failure))} || jsonb_build_object('at', now())`;
}

/** How many polls in a row fail before people hear the feed is unhealthy. */
const unhealthyFailures = 3;

/**
 * Records a failed poll on the cursor without moving it: one more failure, the failure itself, and a due time backed off from the interval; the third failure in a row queues one notice that the feed is unhealthy, naming the failure's code only, which the admins hear unless that failure may pass on its own, a self-healing outage nobody is told of.
 * @param database The typed database.
 * @param feed The claimed feed.
 * @param failure What failed.
 * @returns Nothing, or the database failure.
 */
async function recordFailure(
  database: Database,
  feed: ClaimRow,
  failure: FailureFacts,
): Promise<Result<void, DatabaseFailure>> {
  const delay = Math.min(
    Math.max(backoffCapSeconds, feed.poll_seconds),
    feed.poll_seconds * 2 ** Math.min(feed.failures + 1, 16),
  );
  return transaction(database, async (open) => {
    const cursor = await open
      .updateTable('cursors')
      .set({
        failures: sql<number>`least(failures + 1, 32767)`,
        last_failure: stampedFailure(failure),
        due_at: sql<Date>`now() + make_interval(secs => ${delay})`,
      })
      .where('feed_id', '=', feed.feed_id)
      .where('version', '=', feed.version)
      .returning(['failures', 'advanced_at'])
      .executeTakeFirst();
    if (cursor?.failures === unhealthyFailures)
      await enqueueHealth(open, {
        runId: null,
        dedupeKey: `health:unhealthy:${feed.feed_id}:${cursor.advanced_at.toISOString()}`,
        event: failure.retry === 'temporary' ? 'outage' : 'feed_problem',
        state: 'unhealthy',
        summary: `The ${feed.extension} feed ${feed.name} of project ${feed.slug} failed ${unhealthyFailures} polls in a row. The last failure was ${failure.code ?? failure.kind}.`,
      });
    return ok(undefined);
  });
}

/**
 * Puts off a feed whose poll a rate limit refused, without counting a failure or telling anyone: the cursor stays where it is and keeps the refusal as its last failure, so an Admin sees the feed is held back, unless failures in a row are counting, whose last failure it keeps, and the feed is due again when the limit resets, at least one interval and at most an hour from now.
 * @param database The typed database.
 * @param feed The claimed feed.
 * @param failure The refusal, with when the vendor said the call may be sent again, if it said.
 * @returns Nothing, or the database failure.
 */
async function recordLimited(
  database: Database,
  feed: ClaimRow,
  failure: FailureFacts,
): Promise<Result<void, DatabaseFailure>> {
  const reset = failure.retryAt ?? new Date(0);
  return transaction(database, async (open) => {
    await open
      .updateTable('cursors')
      .set({
        last_failure: sql<JsonValue>`CASE WHEN failures = 0 THEN ${stampedFailure(failure)} ELSE last_failure END`,
        due_at: sql<Date>`greatest(now() + make_interval(secs => ${feed.poll_seconds}), least(${reset}::timestamptz, now() + make_interval(secs => ${backoffCapSeconds})))`,
      })
      .where('feed_id', '=', feed.feed_id)
      .where('version', '=', feed.version)
      .execute();
    return ok(undefined);
  });
}

/**
 * Records a failure on the cursor and ends the tick; a poll a rate limit refused is put off until the reset instead, and counts toward nothing.
 * @param database The typed database.
 * @param feed The claimed feed at its current version.
 * @param failure What failed.
 * @param tally What the tick did before it failed.
 * @returns The failed tally, or the database failure that kept the failure from being recorded.
 */
export async function failed(
  database: Database,
  feed: ClaimRow,
  failure: FailureFacts,
  tally: Omit<PollTally, 'outcome'>,
): Promise<Result<PollTally, DatabaseFailure>> {
  const recorded =
    failure.kind === 'rate_limited'
      ? await recordLimited(database, feed, failure)
      : await recordFailure(database, feed, failure);
  return recorded.ok ? ok({ ...tally, outcome: 'failed' }) : recorded;
}
