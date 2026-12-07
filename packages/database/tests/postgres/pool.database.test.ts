import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { asOwner, freshDatabase } from '../../src/harness';
import { createDatabase, defaultSessionLimits } from '../../src/postgres/pool';

const fresh = await freshDatabase();

afterAll(fresh.drop);

describe('a pooled connection', () => {
  test('starts with the session limits and UTC', async () => {
    const shown = await sql<{ statement: string; lock: string; idle: string; zone: string }>`
      SELECT current_setting('statement_timeout') AS statement, current_setting('lock_timeout') AS lock,
        current_setting('idle_in_transaction_session_timeout') AS idle, current_setting('TimeZone') AS zone`.execute(
      fresh.database,
    );
    expect(shown.rows).toEqual([{ statement: '5s', lock: '2s', idle: '10s', zone: 'UTC' }]);
  });

  test('reads int8 as a number and timestamptz as a Date', async () => {
    const read = await sql<{
      count: unknown;
      at: unknown;
    }>`SELECT count(*) AS count, now() AS at`.execute(fresh.database);
    expect(read.rows.map((row) => [typeof row.count, row.at instanceof Date])).toEqual([
      ['number', true],
    ]);
  });

  test('survives the server closing an idle connection and opens a new one', async () => {
    const closed = Promise.withResolvers<Error>();
    const solo = createDatabase({
      ...defaultSessionLimits,
      url: fresh.applicationURL,
      poolSize: 1,
      idleFailure: closed.resolve,
    });
    const before = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(solo);
    await asOwner(fresh.database, (open) =>
      sql`SELECT pg_terminate_backend(${before.rows[0]?.pid ?? 0})`.execute(open),
    );
    const failure = await closed.promise;
    const after = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(solo);
    await solo.destroy();
    expect(failure).toBeInstanceOf(Error);
    expect(after.rows[0]?.pid).not.toBe(before.rows[0]?.pid);
  });
});
