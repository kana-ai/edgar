import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { asOwner, freshDatabase } from '../../src/harness';
import { createDatabase, defaultSessionLimits, jsonb } from '../../src/postgres/pool';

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

  test('stores text a tool printed with a NUL character or half a character, which jsonb refuses as they are', async () => {
    const value = {
      output: 'line one\u0000line two',
      half: 'cut \ud83d',
      ['key\u0000']: ['\udc00 tail', 1, null, true],
    };
    const stored = await sql<{ value: unknown }>`SELECT ${jsonb(value)} AS value`.execute(
      fresh.database,
    );
    expect(stored.rows).toEqual([
      {
        value: {
          output: 'line oneline two',
          half: 'cut \ufffd',
          key: ['\ufffd tail', 1, null, true],
        },
      },
    ]);
  });

  test('drops a NUL character from text it binds, which a text column refuses', async () => {
    const stored = await sql<{ text: string }>`SELECT ${'one\u0000two'}::text AS text`.execute(
      fresh.database,
    );
    expect(stored.rows).toEqual([{ text: 'onetwo' }]);
  });

  test('cleans keys at every depth, the later of two keys that clean alike winning', async () => {
    const stored = await sql<{
      value: unknown;
    }>`SELECT ${jsonb({ outer: { ['in\u0000ner']: 'x', inner: 'y' } })} AS value`.execute(
      fresh.database,
    );
    expect(stored.rows).toEqual([{ value: { outer: { inner: 'y' } } }]);
  });

  test('drops a NUL from the strings of a bound array and of an in list', async () => {
    const stored = await sql<{
      tags: string[];
    }>`SELECT ${['a\u0000b', 'c']}::text[] AS tags`.execute(fresh.database);
    expect(stored.rows).toEqual([{ tags: ['ab', 'c'] }]);
    const found = await fresh.database
      .selectFrom('projects')
      .select('name')
      .where('name', 'in', ['x\u0000y', 'z'])
      .execute();
    expect(found).toEqual([]);
  });
});
