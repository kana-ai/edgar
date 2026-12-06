import { ok, type Result } from '@edgar/core';
import { transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { enqueueHealth, spendState, type SpendCaps, type SpendState } from '@edgar/engine';

/** How often a worker looks whether the workspace reached a money cap. */
export const spendMilliseconds = 60_000;

/** The health notice a reached money cap queues: its key, once per window, and what it says. */
interface HeldNotice {
  readonly dedupeKey: string;
  readonly summary: string;
}

/**
 * Says which money cap holds new runs and until when, keyed once per UTC day or month, with no figure, since the notice reaches people who are no Admin; the monthly cap is named when both are reached, since it holds longer.
 * @param state The spend of the current UTC day and month against their caps.
 * @param now The time of the look, which names the window.
 * @returns The notice, or nothing while every cap has room.
 */
export function heldNotice(state: SpendState, now: Date): HeldNotice | undefined {
  if (!state.held) return undefined;
  const { monthly } = state;
  const month = monthly.cap !== undefined && monthly.spent >= monthly.cap;
  const window = month ? monthly : state.daily;
  if (window.cap === undefined) return undefined;
  const day = now.toISOString().slice(0, 10);
  const key = month ? `month:${day.slice(0, 7)}` : `day:${day}`;
  const until = month ? '00:00 UTC on the first day of next month' : '00:00 UTC';
  return {
    dedupeKey: `health:spend:${key}`,
    summary: `The workspace reached its ${month ? 'monthly' : 'daily'} money cap, so EDGAR starts no new run until ${until}. Runs under way carry on. An Admin sees the spend on the Usage page.`,
  };
}

/**
 * Looks once whether the workspace reached a money cap, and then queues one `unhealthy` health notice for the admins for that day or month, however many workers look.
 * @param database The worker's database.
 * @param caps The workspace's money caps.
 * @param now The clock (tests replace it).
 * @returns Nothing checked, as the watch loop counts it, or the database failure.
 */
export async function watchSpend(
  database: Database,
  caps: SpendCaps,
  now: () => Date = () => new Date(),
): Promise<Result<{ readonly checked: number }, DatabaseFailure>> {
  const state = await spendState(database, caps);
  if (!state.ok) return state;
  const notice = heldNotice(state.value, now());
  if (notice === undefined) return ok({ checked: 0 });
  const queued = await transaction(database, async (open) =>
    ok(
      await enqueueHealth(open, {
        runId: null,
        event: 'admin_problem',
        state: 'unhealthy',
        ...notice,
      }),
    ),
  );
  return queued.ok ? ok({ checked: 0 }) : queued;
}
