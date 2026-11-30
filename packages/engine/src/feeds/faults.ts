import { runId, type Problem, type Retry } from '@edgar/core';
import { transaction, type Database } from '@edgar/database';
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
 * Counts a run's failed watch passes in a row, from nothing again on a pass that judged it, and keeps why on the run when the count reaches the bound, once per watch, stage and code; the wait goes on.
 * shortcut: a later pass that judges the run does not take the kept reason back, so the run page shows it until the wait ends; keep a recovery signal when a reason outlives its cause.
 * @param database The typed database.
 * @param run The waiting run.
 * @param watch Which watch, `pull` or `deploy`.
 * @param fault Why this pass could not judge it, or undefined when it did.
 * @param options The failed passes in a row by run, kept across passes, and the release that sends; without counts no reason is kept.
 * @returns Nothing, or the fault when keeping the reason failed.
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
    streaks.delete(run);
    return undefined;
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
