import { runId, type Problem, type Retry } from '@edgar/core';
import { read, transaction, type Database, type JsonValue } from '@edgar/database';
import { sql } from 'kysely';
import { sendSignal } from '../store/signals';

/** Why a watch could not judge one run this pass: the stage that failed, and the code, operation and retry state of the problem when a call or the database said why. */
export type WatchFault = {
  readonly kind: 'failed';
  readonly stage: string;
  readonly code?: string;
  readonly operation?: string;
  readonly retry?: Retry;
};

/** One run a watch pass could not judge, and why. */
export type WatchFailure = WatchFault & { readonly runId: string };

/** The signal a run keeps once its watch failed `troubleBound` passes in a row, with why; nothing waits on it, and the run page reads the newest. */
export const watchTroubleSignal = 'watch.unchecked';

/** The failed passes in a row after which a run keeps why its watch fails. */
export const troubleBound = 10;

const streakLimit = 10_000;

/**
 * Names the stage a watch failed at, with the problem's code, operation and retry state when there is one.
 * @param stage The stage, such as `input` or `placement`.
 * @param failure The problem a call or the database returned, if any.
 * @returns The fault.
 */
export function faultOf(
  stage: string,
  failure?: Problem & { readonly retry?: Retry; readonly operation?: string },
): WatchFault {
  if (failure === undefined) return { kind: 'failed', stage };
  return {
    kind: 'failed',
    stage,
    code: failure.code,
    ...(failure.retry === undefined ? {} : { retry: failure.retry }),
    ...(failure.operation === undefined ? {} : { operation: failure.operation }),
  };
}

/**
 * Marks the run's kept reasons of one watch cleared, and frees their dedupe key so the same reason can be kept again later.
 * @param database The typed database.
 * @param run The waiting run.
 * @param watch Which watch, `pull` or `deploy`.
 * @returns Nothing, or the fault when the database failed.
 */
async function cleared(
  database: Database,
  run: string,
  watch: 'pull' | 'deploy',
): Promise<WatchFault | undefined> {
  const done = await read(database, (open) =>
    open
      .updateTable('signals')
      .set({
        dedupe_key: sql<string>`dedupe_key || ':cleared:' || id::text`,
        payload: sql<JsonValue>`payload || '{"cleared": true}'::jsonb`,
      })
      .where('run_id', '=', run)
      .where('name', '=', watchTroubleSignal)
      .where('status', '=', 'kept')
      .where(sql<boolean>`payload ->> 'watch' = ${watch} AND NOT payload ? 'cleared'`)
      .execute(),
  );
  return done.ok ? undefined : faultOf('trouble', done.error);
}

/**
 * Counts a run's failed watch passes in a row, from nothing again on a pass that judged it, and keeps why on the run when the count reaches the bound, once per watch, stage and code; the wait goes on. The first pass that judges the run again clears the kept reason, so the run page no longer shows it.
 * @param database The typed database.
 * @param run The waiting run.
 * @param watch Which watch, `pull` or `deploy`.
 * @param fault Why this pass could not judge it, or undefined when it did.
 * @param options The failed passes in a row by run, kept across passes, and the release that sends; without counts no reason is kept.
 * @returns Nothing, or the fault when keeping or clearing the reason failed.
 */
export async function troubled(
  database: Database,
  run: string,
  watch: 'pull' | 'deploy',
  fault: WatchFault | undefined,
  options: { readonly streaks?: Map<string, number>; readonly release: string },
): Promise<WatchFault | undefined> {
  const { streaks } = options;
  if (streaks === undefined) return undefined;
  if (fault === undefined) {
    if (streaks.get(run) === 0) return undefined;
    const failed = await cleared(database, run, watch);
    if (failed === undefined) streaks.set(run, 0);
    return failed;
  }
  if (streaks.size >= streakLimit) streaks.clear();
  const count = (streaks.get(run) ?? 0) + 1;
  streaks.set(run, count);
  if (count !== troubleBound) return undefined;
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
