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
const agent = await database
  .insertInto('agents')
  .values({
    name: 'assistant',
    kind: 'permanent',
    definition_path: 'agents/assistant/AGENT.md',
    definition: jsonb({}),
    definition_sha256: Buffer.alloc(32),
  })
  .returning('id')
  .executeTakeFirstOrThrow();
await database.insertInto('memory_scopes').values({ project_id: project.id }).execute();
await database
  .insertInto('memories')
  .values({
    project_id: project.id,
    kind: 'fact',
    status: 'active',
    title: 'Tests',
    body: 'Run the tests.',
    content_sha256: Buffer.alloc(32),
    actor: jsonb({ principal: 'member' }),
  })
  .execute();

const agentColumns = sql.raw('(name, kind, definition_path, definition, definition_sha256');
const memoryColumns = sql.raw('(project_id, kind, status, title, body, content_sha256, actor');

const refusals = [
  [
    'agents_name_check',
    'check',
    sql`INSERT INTO agents ${agentColumns}) VALUES ('Bad Name', 'permanent', 'p', '{}', decode(repeat('00', 32), 'hex'))`,
  ],
  [
    'agents_kind_check',
    'check',
    sql`INSERT INTO agents ${agentColumns}) VALUES ('b', 'temporary', 'p', '{}', decode(repeat('00', 32), 'hex'))`,
  ],
  ['agents_status_check', 'check', sql`UPDATE agents SET status = 'paused', retired_at = NULL`],
  ['agents_retired_check', 'check', sql`UPDATE agents SET status = 'retired', retired_at = NULL`],
  [
    'agents_origin_check',
    'check',
    sql`INSERT INTO agents ${agentColumns}, created_by_run) VALUES ('b', 'permanent', 'p', '{}', decode(repeat('00', 32), 'hex'), uuidv7())`,
  ],
  [
    'agents_path_check',
    'check',
    sql`INSERT INTO agents ${agentColumns}) VALUES ('b', 'permanent', NULL, '{}', decode(repeat('00', 32), 'hex'))`,
  ],
  [
    'agents_definition_check',
    'check',
    sql`INSERT INTO agents ${agentColumns}) VALUES ('b', 'permanent', 'p', '[]', decode(repeat('00', 32), 'hex'))`,
  ],
  [
    'agents_sha256_check',
    'check',
    sql`INSERT INTO agents ${agentColumns}) VALUES ('b', 'permanent', 'p', '{}', decode('00', 'hex'))`,
  ],
  [
    'agents_active_name_unique',
    'unique',
    sql`INSERT INTO agents ${agentColumns}) VALUES ('assistant', 'permanent', 'p', '{}', decode(repeat('00', 32), 'hex'))`,
  ],
  [
    'agents_run_fkey',
    'foreign_key',
    sql`INSERT INTO agents ${agentColumns}, created_by_run) VALUES ('b', 'dynamic', NULL, '{}', decode(repeat('00', 32), 'hex'), uuidv7())`,
  ],
  [
    'agents_project_fkey',
    'foreign_key',
    sql`INSERT INTO agents ${agentColumns}, project_id) VALUES ('b', 'permanent', 'p', '{}', decode(repeat('00', 32), 'hex'), uuidv7())`,
  ],
  [
    'memory_scopes_key_unique',
    'unique',
    sql`INSERT INTO memory_scopes (project_id) VALUES (${project.id})`,
  ],
  ['memory_scopes_revision_check', 'check', sql`UPDATE memory_scopes SET revision = -1`],
  ['memory_scopes_entries_check', 'check', sql`UPDATE memory_scopes SET entries = 5001`],
  ['memory_scopes_bytes_check', 'check', sql`UPDATE memory_scopes SET bytes = 20000001`],
  [
    'memory_scopes_agent_fkey',
    'foreign_key',
    sql`INSERT INTO memory_scopes (project_id, agent_id) VALUES (${project.id}, uuidv7())`,
  ],
  ['memories_kind_check', 'check', sql`UPDATE memories SET kind = 'rumour'`],
  ['memories_status_check', 'check', sql`UPDATE memories SET status = 'draft'`],
  ['memories_title_check', 'check', sql`UPDATE memories SET title = ''`],
  ['memories_body_check', 'check', sql`UPDATE memories SET body = repeat('x', 65537)`],
  [
    'memories_tags_check',
    'check',
    sql`UPDATE memories SET tags = array_fill('t'::text, ARRAY[21])`,
  ],
  ['memories_sha256_check', 'check', sql`UPDATE memories SET content_sha256 = decode('00', 'hex')`],
  ['memories_importance_check', 'check', sql`UPDATE memories SET importance = 101`],
  [
    'memories_embedding_check',
    'check',
    sql`UPDATE memories SET embedding = NULL, embedding_model = 'model-a'`,
  ],
  ['memories_actor_check', 'check', sql`UPDATE memories SET actor = '[]'`],
  [
    'memories_content_unique',
    'unique',
    sql`INSERT INTO memories ${memoryColumns}) VALUES (${project.id}, 'fact', 'active', 'Again', 'x', decode(repeat('00', 32), 'hex'), '{}')`,
  ],
  [
    'memories_agent_fkey',
    'foreign_key',
    sql`INSERT INTO memories ${memoryColumns}, agent_id) VALUES (${project.id}, 'fact', 'active', 'T', 'x', decode(repeat('11', 32), 'hex'), '{}', uuidv7())`,
  ],
  [
    'memories_run_fkey',
    'foreign_key',
    sql`INSERT INTO memories ${memoryColumns}, source_run_id) VALUES (${project.id}, 'fact', 'active', 'T', 'x', decode(repeat('22', 32), 'hex'), '{}', uuidv7())`,
  ],
] as const;

describe('the agent and memory tables', () => {
  test.each(refusals)('refuse a bad row by %s', async (constraint, kind, statement) => {
    expect(await runStatement(database, statement)).toMatchObject({
      ok: false,
      error: { code: `error_database_${kind}_violation`, constraint },
    });
  });

  test('let a retired agent name and an agent scope be taken again', async () => {
    const retired = await runStatement(
      database,
      sql`UPDATE agents SET status = 'retired', retired_at = now() WHERE id = ${agent.id}`,
    );
    const reused = await runStatement(
      database,
      sql`INSERT INTO agents ${agentColumns}) VALUES ('assistant', 'permanent', 'p', '{}', decode(repeat('00', 32), 'hex'))`,
    );
    const scoped = await runStatement(
      database,
      sql`INSERT INTO memory_scopes (project_id, agent_id) VALUES (${project.id}, ${agent.id})`,
    );
    expect([retired.ok, reused.ok, scoped.ok]).toEqual([true, true, true]);
  });

  test('keep an embedding together with its model', async () => {
    const embedded = await runStatement(
      database,
      sql`UPDATE memories SET embedding = '[1,2,3]'::vector, embedding_model = 'model-a' RETURNING embedding`,
    );
    expect(embedded).toMatchObject({ ok: true, value: { rows: [{ embedding: '[1,2,3]' }] } });
  });

  test.each(['DELETE FROM agents', 'DELETE FROM memories', 'DELETE FROM memory_scopes'])(
    'refuse the application role: %s',
    async (statement) => {
      expect(await runStatement(database, sql.raw(statement), 'application')).toMatchObject({
        ok: false,
        error: { code: 'error_database_permission_denied', vendorCode: '42501' },
      });
    },
  );

  test('index the memories for search', async () => {
    const indexes = await sql<{ name: string }>`
      SELECT indexname AS name FROM pg_indexes WHERE tablename = 'memories' AND indexdef LIKE '%USING bm25%'`.execute(
      database,
    );
    expect(indexes.rows).toEqual([{ name: 'memories_search_index' }]);
  });
});
