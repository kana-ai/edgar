import { err, fromPromise, ok, type Result } from '@edgar/core';
import pg from 'pg';
import { mapDatabaseFailure, type DatabaseFailure, type Stage } from './failure';
import type { DatabaseURL } from './url';

/** Runs one SQL statement with bound parameters and returns its rows. */
export type QueryRows = (
  sql: string,
  parameters?: readonly unknown[],
) => Promise<readonly unknown[]>;

/**
 * Classifies a driver failure; a thrown value that did not come from the driver is a bug and is thrown on.
 * @param stage Where it failed.
 * @returns A mapper for `fromPromise`.
 */
export function classify(stage: Stage): (thrown: unknown) => DatabaseFailure {
  return (thrown) => {
    const failure = mapDatabaseFailure(thrown, stage);
    if (failure === undefined)
      throw new Error(`database ${stage} failed with a value the driver did not throw`, {
        cause: thrown,
      });
    return failure;
  };
}

/**
 * Ends a connection. A failed end comes after the work's result is known and changes nothing the caller holds, so it is dropped.
 * @param client The connected client.
 * @returns Nothing.
 */
async function end(client: pg.Client): Promise<void> {
  await fromPromise(
    () => client.end(),
    () => undefined,
  );
}

/**
 * Opens one connection with short timeouts, runs the work, and always closes it.
 * @param url The parsed database URL.
 * @param work What to run with the connection.
 * @returns The work's value, or the classified failure.
 */
export async function withConnection<T>(
  url: DatabaseURL,
  work: (query: QueryRows) => Promise<T>,
): Promise<Result<T, readonly DatabaseFailure[]>> {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: 3_000,
    statement_timeout: 5_000,
    query_timeout: 5_000,
  });
  const connected = await fromPromise(() => client.connect(), classify('connect'));
  if (!connected.ok) return err([connected.error]);
  const query: QueryRows = async (sql, parameters) =>
    (
      await client.query<Record<string, unknown>>(
        sql,
        parameters === undefined ? [] : [...parameters],
      )
    ).rows;
  const done = await fromPromise(() => work(query), classify('statement'));
  await end(client);
  return done.ok ? ok(done.value) : err([done.error]);
}
