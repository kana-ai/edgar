import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { err, ok, problem, type RunId } from '@edgar/core';
import { transaction, type Database } from '@edgar/database';
import { freshDatabase, runStatement, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { enqueue } from '../../src/delivery/outbox';
import { owe } from '../../src/delivery/owe';
import { errors } from '../../src/error';
import { purgeExpired, type RetentionDays } from '../../src/scheduler/retention';
import { placeRun, seedProject, seedRun, seedStep } from '../seed';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test's own database, once beforeEach made it.
 * @returns The typed database.
 */
function database(): Database {
  if (fresh.current === undefined) throw new Error('beforeEach did not run');
  return fresh.current.database;
}

beforeEach(async () => {
  fresh.current = await freshDatabase();
});

afterEach(async () => {
  await fresh.current?.drop();
});

/**
 * Runs one retention pass with a fixed setting.
 * @param days The setting the reader returns.
 * @param bounds The batch size and the most batches, 500 and 20 unless given.
 * @returns How many runs the pass deleted.
 */
async function pass(
  days: RetentionDays,
  bounds: { readonly batch: number; readonly maxBatches: number } = { batch: 500, maxBatches: 20 },
): Promise<number> {
  const purged = await purgeExpired(database(), {
    ...bounds,
    read: async () => ok(days),
    signal: new AbortController().signal,
  });
  if (!purged.ok) throw new Error('the retention pass failed', { cause: purged.error });
  return purged.value.purged;
}

/**
 * Creates a run and moves it to a status, finished the given number of days ago when the status is final.
 * @param status Where the run is.
 * @param daysAgo How long ago it finished, or was created when it is not finished.
 * @returns The run id.
 */
async function runIn(
  status: 'succeeded' | 'failed' | 'cancelled' | 'waiting' | 'parked' | 'pending',
  daysAgo: number,
): Promise<RunId> {
  const run = await seedRun(database(), await seedProject(database()));
  const at = sql<Date>`now() - make_interval(days => ${daysAgo})`;
  const finished = status === 'succeeded' || status === 'failed' || status === 'cancelled';
  await placeRun(database(), run, 'running');
  await database()
    .updateTable('runs')
    .set({
      status,
      created_at: at,
      finished_at: finished ? at : null,
      failure: status === 'failed' ? { code: 'error_test' } : null,
      park_reason: status === 'parked' ? 'crash_budget' : null,
      waiting_on: status === 'waiting' ? 'time' : null,
      wake_at: status === 'waiting' ? sql<Date>`now() + interval '1 day'` : null,
    })
    .where('id', '=', run)
    .execute();
  return run;
}

/**
 * Gives a run one row in every table that records something for it.
 * @param run The run.
 * @returns Once the rows exist.
 */
async function record(run: RunId): Promise<void> {
  const hash = Buffer.alloc(32, 1);
  const step = await seedStep(database(), {
    run_id: run,
    name: 'work',
    kind: 'local',
    status: 'pending',
  });
  const project = await database()
    .selectFrom('runs')
    .select('project_id')
    .where('id', '=', run)
    .executeTakeFirstOrThrow();
  await database()
    .insertInto('step_events')
    .values({
      run_id: run,
      n: 1000,
      step_id: step,
      epoch: 0,
      type: 'step_started',
      actor_kind: 'engine',
      actor_id: 'test',
      release: 'test-release',
      data: {},
    })
    .execute();
  await database()
    .insertInto('signals')
    .values({ run_id: run, name: 'go', dedupe_key: 'once', payload: {}, sent_by: 'test' })
    .execute();
  const transcript = await database()
    .insertInto('artifacts')
    .values({
      run_id: run,
      step_id: step,
      kind: 'transcript',
      path: 'transcript.jsonl',
      sha256: hash,
      bytes: 1,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const session = await database()
    .insertInto('sessions')
    .values({
      run_id: run,
      step_id: step,
      runtime: 'edgar',
      model: 'test-model',
      prefix_sha256: hash,
      definition_sha256: hash,
      transcript_id: transcript.id,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await database()
    .insertInto('session_events')
    .values({ session_id: session.id, n: 1, type: 'usage', data: {} })
    .execute();
  const price = await database()
    .insertInto('prices')
    .values({
      model: 'test-model',
      effective_at: new Date(Date.now() - Math.floor(Math.random() * 1e9)),
      input_micro_usd_per_mtok: 0,
      cache_read_micro_usd_per_mtok: 0,
      cache_write_micro_usd_per_mtok: 0,
      output_micro_usd_per_mtok: 0,
      source: 'https://example.com/prices',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await database()
    .insertInto('usage')
    .values({
      session_id: session.id,
      request_key: 'request-1',
      run_id: run,
      project_id: project.project_id,
      model: 'test-model',
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      price_id: price.id,
      cost_micro_usd: 0,
      complete: true,
    })
    .execute();
  await transaction(database(), async (open) => {
    await enqueue(open, {
      subscriber: 'test',
      runId: run,
      dedupeKey: run,
      payload: {},
      maxAttempts: 1,
    });
    await owe(open, {
      extension: 'tracker',
      target: run,
      slot: 'status',
      desired: 'done',
      runId: run,
    });
    return ok(undefined);
  });
}

/**
 * Counts the rows each table still holds for a run.
 * @param run The run.
 * @returns The count per table.
 */
async function rowsOf(run: RunId): Promise<Readonly<Record<string, number>>> {
  const counted = await sql<{ name: string; rows: number }>`
    SELECT 'runs' AS name, count(*)::int AS rows FROM runs WHERE id = ${run}
    UNION ALL SELECT 'steps', count(*)::int FROM steps WHERE run_id = ${run}
    UNION ALL SELECT 'step_events', count(*)::int FROM step_events WHERE run_id = ${run}
    UNION ALL SELECT 'signals', count(*)::int FROM signals WHERE run_id = ${run}
    UNION ALL SELECT 'artifacts', count(*)::int FROM artifacts WHERE run_id = ${run}
    UNION ALL SELECT 'sessions', count(*)::int FROM sessions WHERE run_id = ${run}
    UNION ALL SELECT 'session_events', count(*)::int FROM session_events e JOIN sessions s ON s.id = e.session_id WHERE s.run_id = ${run}
    UNION ALL SELECT 'usage', count(*)::int FROM usage WHERE run_id = ${run}
    UNION ALL SELECT 'outbox', count(*)::int FROM outbox WHERE run_id = ${run}
    UNION ALL SELECT 'owed_writes', count(*)::int FROM owed_writes WHERE run_id = ${run}`.execute(
    database(),
  );
  return Object.fromEntries(counted.rows.map((row) => [row.name, row.rows]));
}

/**
 * Reads which of some runs still exist.
 * @param runs The runs.
 * @returns The ones left.
 */
async function left(runs: readonly RunId[]): Promise<readonly string[]> {
  const rows = await database().selectFrom('runs').select('id').where('id', 'in', runs).execute();
  return rows.map((row) => row.id).toSorted();
}

const none = {
  runs: 0,
  steps: 0,
  step_events: 0,
  signals: 0,
  artifacts: 0,
  sessions: 0,
  session_events: 0,
  usage: 0,
  outbox: 0,
  owed_writes: 0,
};

describe('purgeExpired', () => {
  test('deletes finished runs older than the setting with everything they recorded, and keeps a recent one', async () => {
    const old = [
      await runIn('succeeded', 100),
      await runIn('failed', 100),
      await runIn('cancelled', 100),
    ];
    const recent = await runIn('succeeded', 10);
    for (const run of [...old, recent]) await record(run);
    const purged = await pass(90);
    expect(purged).toBe(3);
    expect(await Promise.all(old.map(rowsOf))).toEqual([none, none, none]);
    expect((await rowsOf(recent)).runs).toBe(1);
    expect((await rowsOf(recent)).step_events).toBeGreaterThan(0);
  });

  test('never deletes a pending, waiting or parked run, however old', async () => {
    const kept = [
      await runIn('pending', 4000),
      await runIn('waiting', 4000),
      await runIn('parked', 4000),
    ];
    const purged = await pass(1);
    expect(purged).toBe(0);
    expect(await left(kept)).toEqual([...kept].toSorted());
  });

  test('deletes nothing when the setting is forever', async () => {
    const run = await runIn('succeeded', 4000);
    expect(await pass('forever')).toBe(0);
    expect(await left([run])).toEqual([run]);
  });

  test('reads the setting again on every pass, so a change applies without a restart', async () => {
    const run = await runIn('succeeded', 30);
    const setting: { days: RetentionDays } = { days: 90 };
    const options = {
      batch: 500,
      maxBatches: 20,
      read: async () => ok(setting.days),
      signal: new AbortController().signal,
    };
    const before = await purgeExpired(database(), options);
    setting.days = 7;
    const after = await purgeExpired(database(), options);
    expect(before).toEqual(ok({ purged: 0 }));
    expect(after).toEqual(ok({ purged: 1 }));
    expect(await left([run])).toEqual([]);
  });

  test('stops a pass at its bound and leaves the rest to the next pass', async () => {
    const runs = [];
    for (let index = 0; index < 5; index += 1) runs.push(await runIn('succeeded', 100));
    const first = await pass(90, { batch: 2, maxBatches: 2 });
    const remaining = (await left(runs)).length;
    const second = await pass(90, { batch: 2, maxBatches: 2 });
    expect([first, remaining, second]).toEqual([4, 1, 1]);
    expect(await left(runs)).toEqual([]);
  });

  test('clears the links other records keep to a purged run, and keeps those records', async () => {
    const run = await runIn('succeeded', 100);
    const retry = await runIn('failed', 1);
    const project = await seedProject(database());
    await database()
      .updateTable('runs')
      .set({ retry_of: run, retry_from_stage: 0 })
      .where('id', '=', retry)
      .execute();
    const agent = await database()
      .insertInto('agents')
      .values({
        name: 'helper',
        kind: 'dynamic',
        definition: {},
        definition_sha256: Buffer.alloc(32, 2),
        created_by_run: run,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const memory = await database()
      .insertInto('memories')
      .values({
        project_id: project,
        kind: 'fact',
        status: 'active',
        title: 'kept',
        body: 'kept',
        content_sha256: Buffer.alloc(32, 3),
        actor: {},
        source_run_id: run,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    expect(await pass(90)).toBe(1);
    const links = await sql<{ retry: string | null; agent: string | null; memory: string | null }>`
      SELECT (SELECT retry_of FROM runs WHERE id = ${retry}) AS retry,
             (SELECT created_by_run FROM agents WHERE id = ${agent.id}) AS agent,
             (SELECT source_run_id FROM memories WHERE id = ${memory.id}) AS memory`.execute(
      database(),
    );
    expect(links.rows).toEqual([{ retry: null, agent: null, memory: null }]);
    expect(await left([run, retry])).toEqual([retry]);
  });

  test('lets the application role purge only through the function, never with a DELETE of its own', async () => {
    const run = await runIn('succeeded', 100);
    await record(run);
    const direct = await runStatement(
      database(),
      sql`DELETE FROM runs WHERE id = ${run}`,
      'application',
    );
    const flagged = await transaction(database(), async (open) => {
      await sql`SET LOCAL ROLE edgar_application`.execute(open);
      await sql`SELECT set_config('edgar.purging', 'on', true)`.execute(open);
      await sql`DELETE FROM step_events WHERE run_id = ${run}`.execute(open);
      return err(problem(errors, 'error_lease_lost', { run, epoch: 0 }));
    });
    const purged = await runStatement(
      database(),
      sql`SELECT purge_finished_runs(now() - interval '90 days', 10) AS purged`,
      'application',
    );
    expect(direct).toMatchObject({
      ok: false,
      error: { code: 'error_database_permission_denied' },
    });
    expect(flagged).toMatchObject({
      ok: false,
      error: { code: 'error_database_permission_denied' },
    });
    expect(purged).toMatchObject({ ok: true, value: { rows: [{ purged: 1 }] } });
    expect(await rowsOf(run)).toEqual(none);
  });
});
