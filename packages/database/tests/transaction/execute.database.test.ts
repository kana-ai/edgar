import { afterAll, describe, expect, test } from 'bun:test';
import { err, fromPromise, ok } from '@edgar/core';
import { sql } from 'kysely';
import { freshDatabase, race } from '../../src/harness';
import { createDatabase, defaultSessionLimits } from '../../src/postgres/pool';
import { read, transaction } from '../../src/transaction/execute';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

/**
 * Records each pause instead of sleeping.
 * @returns The pause and the attempts it was called with.
 */
function recordedPause(): {
  readonly pause: (attempt: number) => Promise<void>;
  readonly attempts: number[];
} {
  const attempts: number[] = [];
  return { attempts, pause: async (attempt) => void attempts.push(attempt) };
}

/**
 * Inserts a project with the given slug.
 * @param slug The project slug.
 * @returns The project id.
 */
async function project(slug: string): Promise<string> {
  const row = await database
    .insertInto('projects')
    .values({ slug, name: slug, path: `projects/${slug}`, config_digest: 'd' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Counts the projects whose slug starts with a prefix.
 * @param prefix The slug prefix.
 * @returns How many there are.
 */
async function count(prefix: string): Promise<number> {
  const row = await sql<{
    total: number;
  }>`SELECT count(*) AS total FROM projects WHERE starts_with(slug, ${prefix})`.execute(database);
  return row.rows[0]?.total ?? 0;
}

describe('transaction', () => {
  test('retries the loser of two conflicting serializable writers until it succeeds', async () => {
    const { pause, attempts } = recordedPause();
    const writer = (slug: string) => async (open: typeof database, meet: () => Promise<void>) => {
      await sql`SELECT count(*) FROM projects WHERE starts_with(slug, 'skew-')`.execute(open);
      await meet();
      await open
        .insertInto('projects')
        .values({ slug, name: slug, path: slug, config_digest: 'd' })
        .execute();
      return ok(slug);
    };
    const results = await race(database, writer('skew-a'), writer('skew-b'), {
      isolation: 'serializable',
      pause,
    });
    expect({ results, total: await count('skew-'), attempts }).toEqual({
      results: [ok('skew-a'), ok('skew-b')],
      total: 2,
      attempts: [1],
    });
  });

  test('retries a deadlock from opposite lock order', async () => {
    const [first, second] = [await project('lock-a'), await project('lock-b')];
    const { pause, attempts } = recordedPause();
    const locker =
      (one: string, two: string) => async (open: typeof database, meet: () => Promise<void>) => {
        await open.updateTable('projects').set({ name: 'locked' }).where('id', '=', one).execute();
        await meet();
        await open.updateTable('projects').set({ name: 'locked' }).where('id', '=', two).execute();
        return ok(one);
      };
    const results = await race(database, locker(first, second), locker(second, first), { pause });
    expect({ results, attempts }).toEqual({ results: [ok(first), ok(second)], attempts: [1] });
  });

  test('returns a unique violation at once, with its constraint', async () => {
    await project('taken');
    const { pause, attempts } = recordedPause();
    const result = await transaction(
      database,
      async (open) =>
        ok(
          await open
            .insertInto('projects')
            .values({ slug: 'taken', name: 'x', path: 'x', config_digest: 'd' })
            .execute(),
        ),
      { pause },
    );
    expect({ result, attempts }).toMatchObject({
      result: {
        ok: false,
        error: {
          code: 'error_database_unique_violation',
          constraint: 'projects_slug_unique',
          retry: 'permanent',
        },
      },
      attempts: [],
    });
  });

  test('rolls back every write when the body returns an error', async () => {
    const result = await transaction(database, async (open) => {
      await open
        .insertInto('projects')
        .values({ slug: 'undone-a', name: 'a', path: 'a', config_digest: 'd' })
        .execute();
      await open
        .insertInto('projects')
        .values({ slug: 'undone-b', name: 'b', path: 'b', config_digest: 'd' })
        .execute();
      return err('refused');
    });
    expect({ result, total: await count('undone-') }).toEqual({ result: err('refused'), total: 0 });
  });

  test('returns cancelled without an attempt when the signal is aborted', async () => {
    const calls: string[] = [];
    const result = await transaction(
      database,
      async () => {
        calls.push('body');
        return ok(1);
      },
      { signal: AbortSignal.abort() },
    );
    expect({ result, calls }).toMatchObject({
      result: { ok: false, error: { code: 'error_database_cancelled' } },
      calls: [],
    });
  });

  test('marks a serialization failure exhausted after the last attempt', async () => {
    const { pause, attempts } = recordedPause();
    const calls: number[] = [];
    const result = await transaction(
      database,
      async (open) => {
        calls.push(calls.length + 1);
        await sql`DO $$ BEGIN RAISE EXCEPTION 'conflict' USING ERRCODE = '40001'; END $$`.execute(
          open,
        );
        return ok(1);
      },
      { attempts: 3, pause },
    );
    expect({ result, calls, attempts }).toMatchObject({
      result: {
        ok: false,
        error: { code: 'error_database_serialization_failure', retry: 'exhausted' },
      },
      calls: [1, 2, 3],
      attempts: [1, 2],
    });
  });
});

describe('transaction on a lost connection', () => {
  test('returns sent_without_answer and never retries when the server ends the session mid-statement', async () => {
    const { pause, attempts } = recordedPause();
    const calls: number[] = [];
    const result = await transaction(
      database,
      async (open) => {
        calls.push(calls.length + 1);
        await sql`SELECT pg_terminate_backend(pg_backend_pid())`.execute(open);
        return ok(1);
      },
      { pause },
    );
    expect({ result, calls, attempts }).toMatchObject({
      result: {
        ok: false,
        error: {
          code: 'error_database_unavailable',
          retry: 'permanent',
          progress: 'sent_without_answer',
        },
      },
      calls: [1],
      attempts: [],
    });
  });

  test("keeps the body's error when the rollback after it fails", async () => {
    const result = await transaction(database, async (open) => {
      await fromPromise(
        () => sql`SELECT pg_terminate_backend(pg_backend_pid())`.execute(open),
        (thrown) => thrown,
      );
      return err('refused');
    });
    expect(result).toEqual(err('refused'));
  });
});

describe('read', () => {
  test('maps a statement timeout to a failure', async () => {
    const slow = createDatabase({
      ...defaultSessionLimits,
      url: fresh.applicationURL,
      poolSize: 1,
      statementTimeoutMilliseconds: 50,
    });
    const result = await read(slow, async (reader) => sql`SELECT pg_sleep(1)`.execute(reader));
    await slow.destroy();
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_database_statement_timeout', vendorCode: '57014' },
    });
  });
});
