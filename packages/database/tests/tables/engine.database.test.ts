import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { eventTypes, runMoves, runStatuses } from '../../tables';
import { freshDatabase, runStatement } from '../../src/harness';
import * as costlessFailures from '../../migrations/0043_costless_failures';
import { openMigrationDatabase } from '../../src/migrate/run';
import { jsonb } from '../../src/postgres/pool';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const project = await database
  .insertInto('projects')
  .values({ slug: 'web', name: 'Web', path: 'projects/web', config_digest: 'd' })
  .returning('id')
  .executeTakeFirstOrThrow();

const run = await database
  .insertInto('runs')
  .values({
    project_id: project.id,
    workflow: 'card-to-pr',
    workflow_fingerprint: 'f',
    release: 'r1',
    trigger_key: 'card-1',
    title: 'A run',
    budget_micro_usd: 5_000_000,
    deadline_at: new Date(Date.now() + 3_600_000),
    settings: jsonb({}),
    input: jsonb({}),
  })
  .returning('id')
  .executeTakeFirstOrThrow();

const step = await database
  .insertInto('steps')
  .values({
    run_id: run.id,
    name: 'prepare',
    seq: 1,
    stage: 1,
    kind: 'local',
    display: 'hidden',
    max_attempts: 3,
  })
  .returning('id')
  .executeTakeFirstOrThrow();

const worker = await database
  .insertInto('workers')
  .values({ release: 'r1', pid: 1, slots: 2 })
  .returning('id')
  .executeTakeFirstOrThrow();

await database
  .insertInto('signals')
  .values({
    run_id: run.id,
    name: 'answer',
    dedupe_key: 'k1',
    payload: jsonb({}),
    sent_by: 'engine',
  })
  .execute();

const r = run.id;
const s = step.id;
const hash = sql`decode(repeat('ab', 32), 'hex')`;
const shown = `${'c'.repeat(32)}.png`;

await sql`INSERT INTO artifacts (run_id, kind, path, sha256, bytes, public_name)
  VALUES (${r}, 'file', 'evidence/screens/desktop.png', ${hash}, 1, ${shown})`.execute(database);

/**
 * Builds an event insert with the given type and actor.
 * @param n The event position.
 * @param type The event type.
 * @param actor The actor kind.
 * @returns The statement.
 */
function event(n: number, type: string, actor: string = 'engine') {
  return sql`INSERT INTO step_events (run_id, n, step_id, epoch, type, actor_kind, actor_id, release, data)
    VALUES (${r}, ${n}, ${s}, 0, ${type}, ${actor}, 'engine', 'r1', '{}')`;
}

/**
 * Builds an artifact insert with the given path.
 * @param path The artifact path.
 * @returns The statement.
 */
function artifact(path: string) {
  return sql`INSERT INTO artifacts (run_id, kind, path, sha256, bytes) VALUES (${r}, 'log', ${path}, ${hash}, 1)`;
}

const checks = [
  ['runs_status_check', sql`UPDATE runs SET status = 'lost' WHERE id = ${r}`],
  [
    'runs_waiting_on_check',
    sql`UPDATE runs SET status = 'waiting', waiting_on = 'nobody', wake_at = now() WHERE id = ${r}`,
  ],
  ['runs_waiting_check', sql`UPDATE runs SET status = 'waiting' WHERE id = ${r}`],
  ['runs_wake_check', sql`UPDATE runs SET status = 'waiting', waiting_on = 'time' WHERE id = ${r}`],
  ['runs_parked_check', sql`UPDATE runs SET status = 'parked' WHERE id = ${r}`],
  [
    'runs_failed_check',
    sql`UPDATE runs SET status = 'failed', finished_at = now() WHERE id = ${r}`,
  ],
  ['runs_finished_check', sql`UPDATE runs SET status = 'succeeded' WHERE id = ${r}`],
  ['runs_money_check', sql`UPDATE runs SET spent_micro_usd = -1 WHERE id = ${r}`],
  ['runs_deadline_seconds_check', sql`UPDATE runs SET deadline_seconds = 0 WHERE id = ${r}`],
  ['runs_retry_check', sql`UPDATE runs SET retry_from_stage = 1 WHERE id = ${r}`],
  ['steps_kind_check', sql`UPDATE steps SET kind = 'magic' WHERE id = ${s}`],
  ['steps_display_check', sql`UPDATE steps SET display = 'loud' WHERE id = ${s}`],
  ['steps_status_check', sql`UPDATE steps SET status = 'lost' WHERE id = ${s}`],
  ['steps_iteration_check', sql`UPDATE steps SET iteration = -1 WHERE id = ${s}`],
  [
    'steps_jump_check',
    sql`UPDATE steps SET jump_to = 'prepare', status = 'pending' WHERE id = ${s}`,
  ],
  [
    'steps_delivery_check',
    sql`UPDATE steps SET kind = 'remote', delivery = 'maybe', call_key = 'k' WHERE id = ${s}`,
  ],
  [
    'steps_remote_delivery_check',
    sql`UPDATE steps SET kind = 'remote', call_key = 'k' WHERE id = ${s}`,
  ],
  [
    'steps_remote_call_key_check',
    sql`UPDATE steps SET kind = 'remote', delivery = 'lookup' WHERE id = ${s}`,
  ],
  ['steps_remote_delivery_check', sql`UPDATE steps SET delivery = 'lookup' WHERE id = ${s}`],
  ['steps_remote_call_key_check', sql`UPDATE steps SET call_key = 'k' WHERE id = ${s}`],
  ['steps_unknown_check', sql`UPDATE steps SET status = 'unknown' WHERE id = ${s}`],
  ['steps_sent_check', sql`UPDATE steps SET possibly_sent = true WHERE id = ${s}`],
  ['steps_attempt_check', sql`UPDATE steps SET attempt = 4 WHERE id = ${s}`],
  ['steps_finished_check', sql`UPDATE steps SET status = 'succeeded' WHERE id = ${s}`],
  ['step_events_actor_check', event(900, 'run_created', 'robot')],
  ['step_events_type_check', event(901, 'run_exploded')],
  ['signals_status_check', sql`UPDATE signals SET status = 'lost'`],
  ['signals_consumed_check', sql`UPDATE signals SET status = 'consumed'`],
  ['workers_slots_check', sql`UPDATE workers SET slots = 0`],
  [
    'leases_kind_check',
    sql`INSERT INTO leases (kind, subject_id, worker_id, epoch, token_hash, expires_at) VALUES ('job', ${r}, ${worker.id}, 1, ${hash}, now())`,
  ],
  [
    'leases_token_hash_check',
    sql`INSERT INTO leases (kind, subject_id, worker_id, epoch, token_hash, expires_at) VALUES ('run', ${r}, ${worker.id}, 1, '\\x00', now())`,
  ],
  [
    'artifacts_kind_check',
    sql`INSERT INTO artifacts (run_id, kind, path, sha256, bytes) VALUES (${r}, 'video', 'a', ${hash}, 1)`,
  ],
  [
    'artifacts_sha256_check',
    sql`INSERT INTO artifacts (run_id, kind, path, sha256, bytes) VALUES (${r}, 'log', 'a', '\\x00', 1)`,
  ],
  [
    'artifacts_bytes_check',
    sql`INSERT INTO artifacts (run_id, kind, path, sha256, bytes) VALUES (${r}, 'log', 'a', ${hash}, -1)`,
  ],
  [
    'artifacts_public_name_check',
    sql`INSERT INTO artifacts (run_id, kind, path, sha256, bytes, public_name) VALUES (${r}, 'file', 'a', ${hash}, 1, '../desktop.png')`,
  ],
] as const;

type RunStatus = (typeof runStatuses)[number];

const moves: Readonly<Record<RunStatus, readonly RunStatus[]>> = runMoves;

const pairs = runStatuses.flatMap((from) =>
  runStatuses
    .filter((to) => to !== from)
    .map((to): readonly [RunStatus, RunStatus, boolean] => [from, to, moves[from].includes(to)]),
);

/**
 * The run columns a row in a state needs to pass the run checks.
 * @param status The state.
 * @returns The columns as a SQL value list in the order status, waiting_on, park_reason, failure, finished_at.
 */
function shaped(status: RunStatus) {
  const finished = status === 'succeeded' || status === 'failed' || status === 'cancelled';
  return sql`${status}, ${status === 'waiting' ? 'person' : null}::text, ${status === 'parked' ? 'crash_budget' : null}::text,
    ${status === 'failed' ? '{"code":"error_test"}' : null}::jsonb, ${finished ? new Date() : null}::timestamptz`;
}

/**
 * Inserts a copy of the shared run straight into a state, which no trigger checks.
 * @param status The state.
 * @returns The new run's id.
 */
async function placed(status: RunStatus): Promise<string> {
  const row = await sql<{ readonly id: string }>`
    INSERT INTO runs (project_id, workflow, workflow_fingerprint, release, trigger_key, title, budget_micro_usd, deadline_at, settings, input,
      status, waiting_on, park_reason, failure, finished_at)
    SELECT project_id, workflow, workflow_fingerprint, release, gen_random_uuid()::text, title, budget_micro_usd, deadline_at, settings, input, ${shaped(status)}
    FROM runs WHERE id = ${r}
    RETURNING id`.execute(database);
  const id = row.rows[0]?.id;
  if (id === undefined) throw new Error('placing a run returned no row');
  return id;
}

const uniques = [
  [
    'runs_trigger_unique',
    sql`INSERT INTO runs (project_id, workflow, workflow_fingerprint, release, trigger_key, title, budget_micro_usd, deadline_at, settings, input)
    SELECT project_id, workflow, workflow_fingerprint, release, trigger_key, title, budget_micro_usd, deadline_at, settings, input FROM runs WHERE id = ${r}`,
  ],
  [
    'steps_run_name_iteration_unique',
    sql`INSERT INTO steps (run_id, name, seq, stage, kind, display, max_attempts) VALUES (${r}, 'prepare', 2, 1, 'local', 'hidden', 1)`,
  ],
  [
    'steps_run_seq_unique',
    sql`INSERT INTO steps (run_id, name, seq, stage, kind, display, max_attempts) VALUES (${r}, 'other', 1, 1, 'local', 'hidden', 1)`,
  ],
  [
    'signals_dedupe_unique',
    sql`INSERT INTO signals (run_id, name, dedupe_key, payload, sent_by) VALUES (${r}, 'answer', 'k1', '{}', 'engine')`,
  ],
  [
    'artifacts_public_name_unique',
    sql`INSERT INTO artifacts (run_id, kind, path, sha256, bytes, public_name) VALUES (${r}, 'file', 'evidence/screens/phone.png', ${hash}, 1, ${shown})`,
  ],
] as const;

describe('the engine tables', () => {
  test.each(checks)('refuse a bad row by %s', async (constraint, statement) => {
    expect(await runStatement(database, statement)).toMatchObject({
      ok: false,
      error: { code: 'error_database_check_violation', kind: 'rejected', constraint },
    });
  });

  test.each(pairs)(
    'check the run move from %s to %s against the move table (legal: %p)',
    async (from, to, legal) => {
      const id = await placed(from);
      const moved = await runStatement(
        database,
        sql`UPDATE runs SET (status, waiting_on, park_reason, failure, finished_at) = (${shaped(to)}) WHERE id = ${id}`,
      );
      expect(moved.ok ? 'moved' : [moved.error.code, moved.error.constraint]).toEqual(
        legal ? 'moved' : ['error_database_check_violation', 'runs_move_check'],
      );
    },
  );

  test.each(uniques)('refuse a duplicate by %s', async (constraint, statement) => {
    expect(await runStatement(database, statement)).toMatchObject({
      ok: false,
      error: { code: 'error_database_unique_violation', kind: 'conflict', constraint },
    });
  });

  test.each(['../escape', 'logs/../../escape', '/etc/passwd', 'logs\\run.log', ''])(
    'refuse the artifact path %p',
    async (path) => {
      expect(await runStatement(database, artifact(path))).toMatchObject({
        ok: false,
        error: { constraint: 'artifacts_path_check' },
      });
    },
  );

  test('take an artifact path under the run folder', async () => {
    expect((await runStatement(database, artifact('logs/run..1.log'))).ok).toBe(true);
  });

  test('take every event type the code lists', async () => {
    const statements = eventTypes.map((type, index) => event(index + 1, type));
    const result = await runStatement(
      database,
      sql`WITH ${sql.join(statements.map((statement, index) => sql`e${sql.raw(String(index))} AS (${statement})`))} SELECT 1 AS done`,
    );
    expect(result).toMatchObject({ ok: true, value: { rows: [{ done: 1 }] } });
  });

  test('index step_events in the order the events feed pages through them', async () => {
    const indexes = await sql<{ definition: string }>`
      SELECT indexdef AS definition FROM pg_indexes WHERE indexname = 'step_events_order_index'`.execute(
      database,
    );
    expect(indexes.rows).toEqual([
      {
        definition:
          'CREATE INDEX step_events_order_index ON public.step_events USING btree (at, run_id, n)',
      },
    ]);
  });

  test('keep step_events append-only for the owner, by trigger', async () => {
    await runStatement(database, event(1000, 'run_created'));
    expect({
      updated: await runStatement(database, sql`UPDATE step_events SET data = '{}'`),
      deleted: await runStatement(database, sql`DELETE FROM step_events`),
      truncated: await runStatement(database, sql`TRUNCATE step_events`),
    }).toMatchObject({
      updated: {
        ok: false,
        error: { code: 'error_database_append_only', kind: 'rejected', vendorCode: '0A000' },
      },
      deleted: { ok: false, error: { code: 'error_database_append_only', vendorCode: '0A000' } },
      truncated: { ok: false, error: { code: 'error_database_append_only', vendorCode: '0A000' } },
    });
  });

  test.each([
    'UPDATE step_events SET data = data',
    'DELETE FROM step_events',
    'TRUNCATE step_events',
  ])('refuse the application role: %s', async (statement) => {
    expect(await runStatement(database, sql.raw(statement), 'application')).toMatchObject({
      ok: false,
      error: { code: 'error_database_permission_denied', vendorCode: '42501' },
    });
  });

  test('let the application role append an event', async () => {
    expect((await runStatement(database, event(2000, 'run_claimed'), 'application')).ok).toBe(true);
  });
});

describe('0043_costless_failures', () => {
  test('rewrites a run and a step stopped by their money cap to name no figure, and leaves other failures alone', async () => {
    const failed = (message: string, code: string) =>
      jsonb({ code, kind: 'rejected', message, fix: 'Raise the run budget, or cancel the run.' });
    const capped = failed(
      'The run has spent its budget of 5000000 micro-dollars.',
      'error_run_budget_spent',
    );
    const other = failed('The run passed its deadline.', 'error_run_deadline_passed');
    const rows = await database
      .insertInto('runs')
      .values(
        [capped, other].map((failure, index) => ({
          project_id: project.id,
          workflow: 'card-to-pr',
          workflow_fingerprint: 'f',
          release: 'r1',
          trigger_key: `capped-${index}`,
          title: 'A capped run',
          budget_micro_usd: 5_000_000,
          deadline_at: new Date(Date.now() + 3_600_000),
          settings: jsonb({}),
          input: jsonb({}),
          status: 'failed' as const,
          failure,
          finished_at: new Date(),
        })),
      )
      .returning('id')
      .execute();
    const runIds = rows.map((row) => row.id);
    await database
      .insertInto('steps')
      .values({
        run_id: runIds[0] ?? '',
        name: 'implement',
        seq: 1,
        stage: 1,
        kind: 'agent',
        display: 'hidden',
        max_attempts: 1,
        status: 'failed',
        failure: capped,
        finished_at: new Date(),
      })
      .execute();
    await using migration = openMigrationDatabase(fresh.url);
    await costlessFailures.up(migration);
    const runs = await database
      .selectFrom('runs')
      .select(sql<string>`failure->>'message'`.as('message'))
      .where('id', 'in', runIds)
      .orderBy('trigger_key')
      .execute();
    const steps = await database
      .selectFrom('steps')
      .select(sql<string>`failure->>'message'`.as('message'))
      .where('run_id', 'in', runIds)
      .execute();
    expect([runs.map((row) => row.message), steps.map((row) => row.message)]).toEqual([
      ['The run has spent its budget.', 'The run passed its deadline.'],
      ['The run has spent its budget.'],
    ]);
  });
});
