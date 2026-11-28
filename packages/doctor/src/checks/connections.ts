import type { Workspace } from '@edgar/configuration';
import { err, ok, problem, type Environment, type Problems, type Result } from '@edgar/core';
import {
  defaultSessionLimits,
  parseDatabaseURL,
  withConnection,
  type DatabaseURL,
  type QueryRows,
} from '@edgar/database';
import { errors } from '../error';
import { failures, pass, skip, type Check } from '../report/check';

/** The connections the server takes in total and how many it keeps for superusers. */
export interface ConnectionLimits {
  readonly max: number;
  readonly reserved: number;
}

/** Reads the server's connection limits; replaced in tests. */
export type InspectConnections = (url: DatabaseURL) => Promise<Result<ConnectionLimits, Problems>>;

/** The background loops of one worker that each hold a connection while they run: claim, reap, wake, the two drains and the feed poll. */
const workerLoops = 6;

/**
 * Reads one whole, non-negative count from a result row, which the driver gives as text or as a number.
 * @param row The row.
 * @param column The column.
 * @returns The count, or undefined when the column is missing or not a count.
 */
function countOf(row: unknown, column: string): number | undefined {
  if (typeof row !== 'object' || row === null) return undefined;
  const value: unknown = Object.entries(row).find(([name]) => name === column)?.[1];
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

/**
 * Sizes the pool of one worker process: a connection per slot and one per background loop.
 * @param slots The runs the process holds at once.
 * @returns The pool size.
 */
export function workerPoolSize(slots: number): number {
  return slots + workerLoops;
}

/**
 * Adds up the connections a deployment opens: each worker's pool and wake listener, and the one API pool.
 * @param processes The worker processes.
 * @param slots The slots of each worker.
 * @returns The most connections open at once.
 */
export function connectionBudget(processes: number, slots: number): number {
  return processes * (workerPoolSize(slots) + 1) + defaultSessionLimits.poolSize;
}

/**
 * Reads max_connections and the connections kept back for superusers and reserved roles.
 * @param query Runs one statement on an open connection.
 * @returns The limits, or the problem of an answer that does not parse.
 */
export async function readLimits(query: QueryRows): Promise<Result<ConnectionLimits, Problems>> {
  const rows = await query(
    "SELECT current_setting('max_connections') AS max, current_setting('superuser_reserved_connections')::int + coalesce(current_setting('reserved_connections', true)::int, 0) AS reserved",
  );
  const max = countOf(rows[0], 'max');
  const reserved = countOf(rows[0], 'reserved');
  return max === undefined || reserved === undefined
    ? err([problem(errors, 'error_connection_limits_unreadable')])
    : ok({ max, reserved });
}

/**
 * Connects once and reads the connection limits.
 * @param url The parsed database URL.
 * @returns The limits, or every problem.
 */
async function inspectConnections(url: DatabaseURL): Promise<Result<ConnectionLimits, Problems>> {
  const result = await withConnection(url, readLimits);
  return result.ok ? result.value : err(result.error);
}

/**
 * Checks that the deployment's connection budget fits what the server allows to ordinary roles.
 * @param workspace The loaded workspace, or undefined when it did not load.
 * @param environment The workspace's variables.
 * @param budget The most connections the deployment opens.
 * @param inspect Reads the server's limits.
 * @returns The connections check; skipped while the database check fails.
 */
export async function checkConnections(
  workspace: Workspace | undefined,
  environment: Environment,
  budget: number,
  inspect: InspectConnections = inspectConnections,
): Promise<readonly Check[]> {
  if (workspace === undefined) return [skip('connections', 'skipped until the workspace loads')];
  const variable = workspace.file.database.url_variable;
  const url = parseDatabaseURL(environment[variable] ?? '', variable);
  if (!url.ok) return [skip('connections', 'skipped until the database URL is set')];
  const limits = await inspect(url.value);
  if (!limits.ok) return failures('connections', limits.error);
  const allowed = limits.value.max - limits.value.reserved;
  if (budget > allowed) {
    const details = { budget, allowed, max: limits.value.max };
    return failures('connections', [problem(errors, 'error_connection_budget_exceeded', details)]);
  }
  return [pass('connections', `${budget} of ${allowed} connections budgeted`)];
}
