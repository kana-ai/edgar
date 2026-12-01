import { microUsd, ok, type MicroUsd, type Result } from '@edgar/core';
import { read, type Database, type DatabaseFailure } from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';

/** The workspace's money caps for the UTC day and the UTC month, in micro-dollars; an absent cap holds nothing. */
export interface SpendCaps {
  readonly daily: MicroUsd | undefined;
  readonly monthly: MicroUsd | undefined;
}

/** One window's cap, absent for none, and what the workspace spent in it. */
export interface WindowSpend {
  readonly cap: MicroUsd | undefined;
  readonly spent: MicroUsd;
}

/** The spend of the current UTC day and month against their caps, and whether new runs wait for it. */
export interface SpendState {
  readonly daily: WindowSpend;
  readonly monthly: WindowSpend;
  readonly held: boolean;
}

/**
 * Reads the money caps of `[limits]`, in micro-dollars.
 * @param limits The parsed `[limits]` dollars, absent for none.
 * @returns The caps.
 */
export function spendCapsOf(limits: {
  readonly daily_usd?: number | undefined;
  readonly monthly_usd?: number | undefined;
}): SpendCaps {
  const micro = (usd: number | undefined) =>
    usd === undefined ? undefined : microUsd.parse(Math.round(usd * 1_000_000));
  return { daily: micro(limits.daily_usd), monthly: micro(limits.monthly_usd) };
}

/**
 * Reads the money cap a new run gets from `[limits] run_usd`, in micro-dollars; with none set a run gets the largest cap it can hold, so money never stops it.
 * @param limits The parsed `[limits]` dollars, absent for none.
 * @returns The cap.
 */
export function runBudgetOf(limits: { readonly run_usd?: number | undefined }): MicroUsd {
  const usd = limits.run_usd;
  return microUsd.parse(usd === undefined ? Number.MAX_SAFE_INTEGER : Math.round(usd * 1_000_000));
}

/**
 * The spend of the workspace in the current UTC day and month, as one row `s` of `day` and `month`.
 * shortcut: it sums the month's usage rows each time a capped claim has a new run to start; keep a running total once a month holds far more than a hundred thousand model requests.
 * @returns The subquery.
 */
function windowSpend(): RawBuilder<{ day: number; month: number }> {
  return sql`(SELECT coalesce(sum(u.cost_micro_usd) FILTER (WHERE u.recorded_at >= date_trunc('day', now(), 'UTC')), 0)::bigint AS day,
    coalesce(sum(u.cost_micro_usd), 0)::bigint AS month
    FROM usage u WHERE u.recorded_at >= date_trunc('month', now(), 'UTC')) s`;
}

/**
 * Tells, in SQL over `s`, whether the spend is below every cap set.
 * @param caps The caps.
 * @returns The condition.
 */
function below(caps: SpendCaps): RawBuilder<boolean> {
  const daily = caps.daily ?? null;
  const monthly = caps.monthly ?? null;
  return sql<boolean>`((${daily}::bigint IS NULL OR s.day < ${daily}::bigint) AND (${monthly}::bigint IS NULL OR s.month < ${monthly}::bigint))`;
}

/**
 * Tells, in SQL, whether a new run may start under the caps; with no cap set it always may, and nothing is summed.
 * @param caps The caps, if any.
 * @returns The condition.
 */
export function underSpendCaps(caps: SpendCaps | undefined): RawBuilder<boolean> {
  if (caps === undefined || (caps.daily === undefined && caps.monthly === undefined))
    return sql<boolean>`true`;
  return sql<boolean>`(SELECT ${below(caps)} FROM ${windowSpend()})`;
}

/**
 * Reads the spend of the current UTC day and month, and whether a cap holds new runs.
 * @param database The database.
 * @param caps The caps.
 * @returns The state, or the database failure.
 */
export async function spendState(
  database: Database,
  caps: SpendCaps,
): Promise<Result<SpendState, DatabaseFailure>> {
  const rows = await read(database, (reader) =>
    sql<{
      day: number;
      month: number;
      under: boolean;
    }>`SELECT s.day, s.month, ${below(caps)} AS under FROM ${windowSpend()}`.execute(reader),
  );
  if (!rows.ok) return rows;
  const [row] = rows.value.rows;
  const spent = { day: microUsd.parse(row?.day ?? 0), month: microUsd.parse(row?.month ?? 0) };
  return ok({
    daily: { cap: caps.daily, spent: spent.day },
    monthly: { cap: caps.monthly, spent: spent.month },
    held: row?.under === false,
  });
}
