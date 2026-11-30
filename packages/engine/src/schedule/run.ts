import { ok, type ProviderError, type Result, type Schedule } from '@edgar/core';
import {
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import { sql } from 'kysely';
import type { EngineLog } from '../scheduler/holder';

/** The schedules this release knows by mount id, the stop signal, the longest one run may take, and where each run is logged. */
export interface ScheduleOptions {
  readonly schedules: ReadonlyMap<string, Schedule>;
  readonly signal: AbortSignal;
  /** At most so long for one run, in milliseconds; a minute by default, and never more than the schedule's period. */
  readonly timeoutMilliseconds?: number;
  readonly log: EngineLog;
}

/** One mount whose run failed in a pass, and the failure's code. */
interface ScheduleFailure {
  readonly mountId: string;
  readonly code: string;
}

/** What one schedule pass did: the runs, how many failed, and each failed mount with its code. */
export interface ScheduleTally {
  readonly ran: number;
  readonly failed: number;
  readonly failures: readonly ScheduleFailure[];
}

/** One run of a pass: its mount and what it answered. */
interface ScheduleOutcome {
  readonly mountId: string;
  readonly outcome: Result<void, ProviderError>;
}

const defaultTimeout = 60_000;

const lastCodeLength = 200;

/**
 * How long one run may take: the timeout asked for, a minute by default, and never more than the period, so a run ends before the schedule is due again.
 * @param schedule The schedule.
 * @param timeout The timeout asked for, in milliseconds.
 * @returns The timeout in milliseconds.
 */
export function runTimeout(
  schedule: Pick<Schedule, 'everyMinutes'>,
  timeout: number = defaultTimeout,
): number {
  return Math.min(timeout, schedule.everyMinutes * 60_000);
}

/**
 * Counts the runs of a pass and names each failed mount by its code.
 * @param outcomes The runs of the pass, in order.
 * @returns The tally.
 */
export function tallyOf(outcomes: readonly ScheduleOutcome[]): ScheduleTally {
  const failures = outcomes.flatMap(({ mountId, outcome }) =>
    outcome.ok ? [] : [{ mountId, code: outcome.error.code }],
  );
  return { ran: outcomes.length, failed: failures.length, failures };
}

/**
 * Claims the known mount due longest, pushing its due time a period forward before it runs, so one worker runs it at a time; a mount this release does not know is left alone.
 * @param open The claim's transaction.
 * @param schedules The schedules this release knows, by mount id.
 * @returns The claimed mount id, or undefined when none is due.
 */
async function claimSchedule(
  open: DatabaseTransaction,
  schedules: ReadonlyMap<string, Schedule>,
): Promise<string | undefined> {
  const known = [...schedules.keys()];
  const minutes = [...schedules.values()].map((schedule) => schedule.everyMinutes);
  const claimed = await sql<{ readonly mount_id: string }>`
    UPDATE schedules s SET due_at = now() + make_interval(mins => k.every), updated_at = now()
    FROM unnest(${known}::text[], ${minutes}::int[]) AS k(mount_id, every)
    WHERE s.mount_id = k.mount_id AND s.mount_id = (
      SELECT mount_id FROM schedules
      WHERE due_at <= now() AND mount_id = ANY(${known}::text[])
      ORDER BY due_at, mount_id
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING s.mount_id`.execute(open);
  return claimed.rows[0]?.mount_id;
}

/**
 * Records a run's outcome: a success clears the failures, a failure adds one and keeps its code.
 * @param database The typed database.
 * @param run The mount and what its run answered.
 * @returns Nothing, or the database failure.
 */
async function record(
  database: Database,
  run: ScheduleOutcome,
): Promise<Result<void, DatabaseFailure>> {
  const set = run.outcome.ok
    ? { failures: 0, last_code: null }
    : {
        failures: sql<number>`failures + 1`,
        last_code: run.outcome.error.code.slice(0, lastCodeLength),
      };
  return transaction(database, async (open) => {
    await open
      .updateTable('schedules')
      .set({ ...set, updated_at: sql<Date>`now()` })
      .where('mount_id', '=', run.mountId)
      .execute();
    return ok(undefined);
  });
}

/**
 * One schedule pass: gives each known mount a row due now if it has none, then claims and runs each due one, at most once per known mount, with a signal that aborts at its timeout or on stop, and records each outcome. A run that throws is a bug and is not caught.
 * @param database The typed database.
 * @param options The schedules this release knows, the stop signal, the run timeout and the log.
 * @returns The tally, or the database failure that ended the pass.
 */
export async function runSchedules(
  database: Database,
  options: ScheduleOptions,
): Promise<Result<ScheduleTally, DatabaseFailure>> {
  const { schedules, signal, log } = options;
  if (schedules.size === 0) return ok(tallyOf([]));
  const rows = [...schedules.keys()].map((mount_id) => ({ mount_id }));
  const added = await transaction(database, async (open) => {
    await open
      .insertInto('schedules')
      .values(rows)
      .onConflict((conflict) => conflict.column('mount_id').doNothing())
      .execute();
    return ok(undefined);
  });
  if (!added.ok) return added;
  const outcomes: ScheduleOutcome[] = [];
  while (outcomes.length < schedules.size && !signal.aborted) {
    const claimed = await transaction(database, async (open) =>
      ok(await claimSchedule(open, schedules)),
    );
    if (!claimed.ok) return claimed;
    const mountId = claimed.value;
    if (mountId === undefined) break;
    const schedule = schedules.get(mountId);
    if (schedule === undefined)
      throw new Error('the claim returned a mount this release does not know');
    const timeout = AbortSignal.timeout(runTimeout(schedule, options.timeoutMilliseconds));
    const outcome = await schedule.run(AbortSignal.any([signal, timeout]));
    const run = { mountId, outcome };
    outcomes.push(run);
    if (outcome.ok) log('info', 'schedule ran', { mount: mountId });
    else log('warn', 'schedule failed', { mount: mountId, code: outcome.error.code });
    const recorded = await record(database, run);
    if (!recorded.ok) return recorded;
  }
  return ok(tallyOf(outcomes));
}
