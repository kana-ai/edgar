import { ok, runId, type Problem, type Retry } from '@edgar/core';
import {
  read,
  transaction,
  type Database,
  type DatabaseTransaction,
  type JsonValue,
} from '@edgar/database';
import { sql } from 'kysely';
import { sendSignal } from '../store/signals';

/** Why a watch could not judge one run this pass: the stage that failed, the code, operation and retry state of the problem when a call or the database said why, and whether a rate limit refused the call. */
export type WatchFault = {
  readonly kind: 'failed';
  readonly stage: string;
  readonly code?: string;
  readonly operation?: string;
  readonly retry?: Retry;
  readonly limited?: true;
  readonly retryAt?: Date;
};

/** One run a watch pass could not judge, and why. */
export type WatchFailure = WatchFault & { readonly runId: string };

/** The signal a run keeps once its watch failed `troubleBound` checks in a row, with why; nothing waits on it, and the run page reads the newest. */
export const watchTroubleSignal = 'watch.unchecked';

/** The failed checks in a row after which a run keeps why its watch fails. */
export const troubleBound = 10;

/**
 * Names the stage a watch failed at, with the problem's code, operation and retry state when there is one, marked limited, with when the call may be sent again when the vendor said, when a rate limit refused the call.
 * @param stage The stage, such as `input` or `placement`.
 * @param failure The problem a call or the database returned, if any.
 * @returns The fault.
 */
export function faultOf(
  stage: string,
  failure?: Problem & {
    readonly retry?: Retry;
    readonly operation?: string;
    readonly retryAt?: Date | undefined;
  },
): WatchFault {
  if (failure === undefined) return { kind: 'failed', stage };
  return {
    kind: 'failed',
    stage,
    code: failure.code,
    ...(failure.retry === undefined ? {} : { retry: failure.retry }),
    ...(failure.operation === undefined ? {} : { operation: failure.operation }),
    ...(failure.kind === 'rate_limited' ? { limited: true } : {}),
    ...(failure.kind === 'rate_limited' && failure.retryAt !== undefined
      ? { retryAt: failure.retryAt }
      : {}),
  };
}

/**
 * Marks the run's kept reasons of one watch cleared, and frees their dedupe key so the same reason can be kept again later.
 * @param open The transaction.
 * @param run The waiting run.
 * @param watch Which watch, `pull` or `deploy`.
 * @returns Once marked.
 */
async function cleared(open: DatabaseTransaction, run: string, watch: 'pull' | 'deploy') {
  await open
    .updateTable('signals')
    .set({
      dedupe_key: sql<string>`dedupe_key || ':cleared:' || id::text`,
      payload: sql<JsonValue>`payload || '{"cleared": true}'::jsonb`,
    })
    .where('run_id', '=', run)
    .where('name', '=', watchTroubleSignal)
    .where('status', '=', 'kept')
    .where(sql<boolean>`payload ->> 'watch' = ${watch} AND NOT payload ? 'cleared'`)
    .execute();
}

/** The longest a check a rate limit refused puts its run off, in seconds. */
const limitedCapSeconds = 3600;

/**
 * When a checked run is due again: one interval from now, or, after a check a rate limit refused, at the reset the vendor named when that is later, at most an hour from now.
 * @param fault Why the check could not judge the run, or undefined when it did.
 * @param seconds The interval.
 * @returns The due time, as SQL.
 */
function nextDue(fault: WatchFault | undefined, seconds: number) {
  const reset = (fault?.limited === true ? fault.retryAt : undefined) ?? new Date(0);
  return sql<Date>`greatest(now() + make_interval(secs => ${seconds}), least(${reset}::timestamptz, now() + make_interval(secs => ${limitedCapSeconds})))`;
}

/**
 * Makes the run due one interval after a check that judged it, counts its failed checks in a row from nothing again, and clears its kept reasons when the count was not nothing already, as on its first check.
 * @param database The typed database.
 * @param run The waiting run.
 * @param watch Which watch, `pull` or `deploy`.
 * @param seconds The interval.
 * @returns Nothing, or the fault when the database failed.
 */
async function judgedAgain(
  database: Database,
  run: string,
  watch: 'pull' | 'deploy',
  seconds: number,
): Promise<WatchFault | undefined> {
  const done = await transaction(database, async (open) => {
    const before = await open
      .selectFrom('watch_checks')
      .select('failures')
      .where('run_id', '=', run)
      .forUpdate()
      .executeTakeFirst();
    await open
      .updateTable('watch_checks')
      .set({ failures: 0, due_at: nextDue(undefined, seconds) })
      .where('run_id', '=', run)
      .execute();
    if (before !== undefined && before.failures !== 0) await cleared(open, run, watch);
    return ok(undefined);
  });
  return done.ok ? undefined : faultOf('trouble', done.error);
}

/**
 * Makes the run due again after a failed check and, unless a rate limit refused the check, counts one more failed check in a row, on its claimed check's row, so every worker counts the same run alike.
 * @param database The typed database.
 * @param run The waiting run.
 * @param fault Why the check could not judge the run.
 * @param seconds The interval.
 * @returns The failed checks in a row, undefined when the run has no claimed check, or the database failure.
 */
function countedFailure(database: Database, run: string, fault: WatchFault, seconds: number) {
  const failures =
    fault.limited === true
      ? sql<number | null>`failures`
      : sql<number>`least(coalesce(failures, 0) + 1, 32767)`;
  return read(database, async (open) => {
    const row = await open
      .updateTable('watch_checks')
      .set({ failures, due_at: nextDue(fault, seconds) })
      .where('run_id', '=', run)
      .returning('failures')
      .executeTakeFirst();
    return row?.failures ?? undefined;
  });
}

/**
 * Makes a checked run due again, and counts its failed checks in a row, across every worker, from nothing again on a check that judged it, keeping why on the run when the count reaches the bound, once per watch, stage and code; the wait goes on. A check a rate limit refused neither counts nor starts the count again, since the run was not judged and nothing is wrong with it, and puts the run off until the reset. The first check that judges the run again clears the kept reason, so the run page no longer shows it.
 * @param database The typed database.
 * @param run The waiting run.
 * @param watch Which watch, `pull` or `deploy`.
 * @param fault Why this check could not judge it, or undefined when it did.
 * @param options The release that sends, and the interval in seconds.
 * @returns Nothing, or the fault when counting, keeping or clearing the reason failed.
 */
export async function troubled(
  database: Database,
  run: string,
  watch: 'pull' | 'deploy',
  fault: WatchFault | undefined,
  options: { readonly release: string; readonly seconds: number },
): Promise<WatchFault | undefined> {
  if (fault === undefined) return judgedAgain(database, run, watch, options.seconds);
  const count = await countedFailure(database, run, fault, options.seconds);
  if (!count.ok) return faultOf('trouble', count.error);
  if (fault.limited === true || count.value !== troubleBound) return undefined;
  const sent = await transaction(database, (open) =>
    sendSignal(open, {
      runId: runId.parse(run),
      name: watchTroubleSignal,
      dedupeKey: `${watch}:${fault.stage}:${fault.code ?? ''}`,
      payload: {
        watch,
        stage: fault.stage,
        ...(fault.code === undefined ? {} : { code: fault.code }),
      },
      sender: { kind: 'engine', id: `${watch}s` },
      release: options.release,
    }),
  );
  return sent.ok ? undefined : faultOf('trouble', sent.error);
}
