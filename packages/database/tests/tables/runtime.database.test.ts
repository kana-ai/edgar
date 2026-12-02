import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { freshDatabase, runStatement } from '../../src/harness';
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
    workflow: 'card',
    workflow_fingerprint: 'f',
    release: 'r1',
    trigger_key: 't1',
    title: 'Card',
    budget_micro_usd: 0,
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
    name: 'implement',
    seq: 1,
    stage: 1,
    kind: 'agent',
    display: 'model',
    max_attempts: 1,
  })
  .returning('id')
  .executeTakeFirstOrThrow();
const session = await database
  .insertInto('sessions')
  .values({
    run_id: run.id,
    step_id: step.id,
    runtime: 'claude-code',
    model: 'claude-sonnet-5-5',
    prefix_sha256: Buffer.alloc(32),
    definition_sha256: Buffer.alloc(32),
  })
  .returning('id')
  .executeTakeFirstOrThrow();
const price = await database
  .selectFrom('prices')
  .select('id')
  .where('model', '=', 'claude-sonnet-5-5')
  .executeTakeFirstOrThrow();
await database
  .insertInto('session_events')
  .values({ session_id: session.id, n: 1, type: 'model.text', data: jsonb({ text: 'hello' }) })
  .execute();

const sessionColumns = sql.raw(
  '(run_id, step_id, runtime, model, prefix_sha256, definition_sha256',
);
const sessionValues = sql`${run.id}, ${step.id}, 'edgar', 'gpt-5.5', decode(repeat('00', 32), 'hex'), decode(repeat('00', 32), 'hex')`;
const priceColumns = sql.raw(
  '(model, effective_at, input_micro_usd_per_mtok, cache_read_micro_usd_per_mtok, cache_write_micro_usd_per_mtok, output_micro_usd_per_mtok, source)',
);

/**
 * Builds a usage insert for the test session.
 * @param requestKey The request key.
 * @param column A column to set to a bad value, if any.
 * @param value The bad value.
 * @returns The statement.
 */
function usageInsert(requestKey: string, column = 'complete', value: unknown = true) {
  const values = {
    session_id: session.id,
    request_key: requestKey,
    run_id: run.id,
    project_id: project.id,
    model: 'claude-sonnet-5-5',
    input_tokens: 10,
    output_tokens: 5,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    price_id: price.id,
    cost_micro_usd: 70,
    complete: true,
    [column]: value,
  };
  const columns = sql.join(Object.keys(values).map((name) => sql.id(name)));
  return sql`INSERT INTO usage (${columns}) VALUES (${sql.join(Object.values(values))})`;
}

await usageInsert('request-0').execute(database);

const refusals = [
  [
    'prices_model_check',
    'check',
    sql`INSERT INTO prices ${priceColumns} VALUES ('Bad Model', now(), 1, 1, 1, 1, 'https://x')`,
  ],
  [
    'prices_input_check',
    'check',
    sql`INSERT INTO prices ${priceColumns} VALUES ('m', now(), -1, 1, 1, 1, 'https://x')`,
  ],
  [
    'prices_cache_read_check',
    'check',
    sql`INSERT INTO prices ${priceColumns} VALUES ('m', now(), 1, -1, 1, 1, 'https://x')`,
  ],
  [
    'prices_cache_write_check',
    'check',
    sql`INSERT INTO prices ${priceColumns} VALUES ('m', now(), 1, 1, -1, 1, 'https://x')`,
  ],
  [
    'prices_output_check',
    'check',
    sql`INSERT INTO prices ${priceColumns} VALUES ('m', now(), 1, 1, 1, -1, 'https://x')`,
  ],
  [
    'prices_source_check',
    'check',
    sql`INSERT INTO prices ${priceColumns} VALUES ('m', now(), 1, 1, 1, 1, 'a book')`,
  ],
  [
    'prices_model_effective_unique',
    'unique',
    sql`INSERT INTO prices ${priceColumns} VALUES ('gpt-5.5', '2026-11-28T00:00:00Z', 1, 1, 1, 1, 'https://x')`,
  ],
  ['sessions_runtime_check', 'check', sql`UPDATE sessions SET runtime = 'Claude CLI'`],
  ['sessions_model_check', 'check', sql`UPDATE sessions SET model = 'Sonnet'`],
  ['sessions_provider_session_check', 'check', sql`UPDATE sessions SET provider_session = ''`],
  ['sessions_prefix_check', 'check', sql`UPDATE sessions SET prefix_sha256 = decode('00', 'hex')`],
  [
    'sessions_definition_check',
    'check',
    sql`UPDATE sessions SET definition_sha256 = decode('00', 'hex')`,
  ],
  ['sessions_cap_check', 'check', sql`UPDATE sessions SET cap_micro_usd = 0`],
  ['sessions_status_check', 'check', sql`UPDATE sessions SET status = 'paused', closed_at = now()`],
  ['sessions_outcome_check', 'check', sql`UPDATE sessions SET outcome = 'fine'`],
  ['sessions_closed_check', 'check', sql`UPDATE sessions SET status = 'closed', closed_at = NULL`],
  ['sessions_parent_check', 'check', sql`UPDATE sessions SET parent_session_id = id`],
  [
    'sessions_parent_fkey',
    'foreign_key',
    sql`INSERT INTO sessions ${sessionColumns}, parent_session_id) VALUES (${sessionValues}, uuidv7())`,
  ],
  [
    'sessions_agent_fkey',
    'foreign_key',
    sql`INSERT INTO sessions ${sessionColumns}, agent_id) VALUES (${sessionValues}, uuidv7())`,
  ],
  [
    'sessions_transcript_fkey',
    'foreign_key',
    sql`INSERT INTO sessions ${sessionColumns}, transcript_id) VALUES (${sessionValues}, uuidv7())`,
  ],
  [
    'session_events_n_check',
    'check',
    sql`INSERT INTO session_events (session_id, n, type, data) VALUES (${session.id}, 0, 'usage', '{}')`,
  ],
  [
    'session_events_type_check',
    'check',
    sql`INSERT INTO session_events (session_id, n, type, data) VALUES (${session.id}, 2, 'step_started', '{}')`,
  ],
  [
    'session_events_data_check',
    'check',
    sql`INSERT INTO session_events (session_id, n, type, data) VALUES (${session.id}, 2, 'usage', '[]')`,
  ],
  [
    'session_events_pkey',
    'unique',
    sql`INSERT INTO session_events (session_id, n, type, data) VALUES (${session.id}, 1, 'usage', '{}')`,
  ],
  ['usage_request_key_check', 'check', usageInsert('has space')],
  ['usage_model_check', 'check', usageInsert('k-model', 'model', 'Sonnet')],
  ['usage_input_check', 'check', usageInsert('k-input', 'input_tokens', -1)],
  ['usage_output_check', 'check', usageInsert('k-output', 'output_tokens', -1)],
  ['usage_cache_read_check', 'check', usageInsert('k-read', 'cache_read_tokens', -1)],
  ['usage_cache_write_check', 'check', usageInsert('k-write', 'cache_write_tokens', -1)],
  ['usage_cost_check', 'check', usageInsert('k-cost', 'cost_micro_usd', -1)],
  ['usage_price_fkey', 'foreign_key', usageInsert('k-price', 'price_id', crypto.randomUUID())],
  ['usage_priced_check', 'check', usageInsert('k-unpriced', 'price_id', null)],
] as const;

describe('the runtime tables', () => {
  test.each(refusals)('refuse a bad row by %s', async (constraint, kind, statement) => {
    expect(await runStatement(database, statement)).toMatchObject({
      ok: false,
      error: { code: `error_database_${kind}_violation`, constraint },
    });
  });

  test('keep a session of any runtime name, not only those EDGAR first knew', async () => {
    const statement = sql`INSERT INTO sessions ${sessionColumns}) VALUES (${run.id}, ${step.id}, 'acme-agent', 'acme-1', decode(repeat('00', 32), 'hex'), decode(repeat('00', 32), 'hex'))`;
    expect((await runStatement(database, statement)).ok).toBe(true);
  });

  test('keep an incomplete, unpriced usage row of a reply with no usage', async () => {
    const statement = sql`INSERT INTO usage (session_id, request_key, run_id, project_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, price_id, cost_micro_usd, complete)
      VALUES (${session.id}, 'k-error-reply', ${run.id}, ${project.id}, 'claude-sonnet-5-5', 0, 0, 0, 0, NULL, 0, false)`;
    expect((await runStatement(database, statement)).ok).toBe(true);
  });

  test('keep one usage row per request key', async () => {
    const first = await runStatement(database, usageInsert('request-1'));
    const replay = await runStatement(database, usageInsert('request-1'));
    expect(first.ok).toBe(true);
    expect(replay).toMatchObject({
      ok: false,
      error: { code: 'error_database_unique_violation', constraint: 'usage_pkey' },
    });
  });

  test('seed a dated price with a source for each model an agent may name', async () => {
    const seeded = await database.selectFrom('prices').select('model').orderBy('model').execute();
    expect(seeded.map((row) => row.model)).toEqual([
      'claude-fable-5-2',
      'claude-haiku-5-5',
      'claude-opus-5',
      'claude-opus-5-5',
      'claude-sonnet-5',
      'claude-sonnet-5-5',
      'gpt-5.3-codex',
      'gpt-5.5',
      'gpt-6.2-astra',
      'gpt-6.2-sol',
    ]);
  });

  test.each([
    "UPDATE session_events SET data = '{}'",
    'DELETE FROM session_events',
    'TRUNCATE session_events',
    "UPDATE prices SET source = 'https://y'",
    'DELETE FROM prices',
    'TRUNCATE prices CASCADE',
    'UPDATE usage SET complete = false',
    'DELETE FROM usage',
    'TRUNCATE usage',
  ])('refuse the owner a change to an append-only table: %s', async (statement) => {
    expect(await runStatement(database, sql.raw(statement))).toMatchObject({
      ok: false,
      error: { vendorCode: '0A000' },
    });
  });

  test.each([
    'DELETE FROM sessions',
    'DELETE FROM session_events',
    'UPDATE session_events SET n = 2',
    'DELETE FROM usage',
    'UPDATE usage SET complete = false',
    "UPDATE prices SET source = 'https://y'",
  ])('refuse the application role: %s', async (statement) => {
    expect(await runStatement(database, sql.raw(statement), 'application')).toMatchObject({
      ok: false,
      error: { code: 'error_database_permission_denied', vendorCode: '42501' },
    });
  });

  test('let a session close with an outcome', async () => {
    const closed = await runStatement(
      database,
      sql`UPDATE sessions SET status = 'closed', closed_at = now(), outcome = 'completed' WHERE id = ${session.id}`,
      'application',
    );
    expect(closed.ok).toBe(true);
  });
});
