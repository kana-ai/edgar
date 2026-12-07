import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { asOwner, freshDatabase, runStatement } from '../../src/harness';
import { jsonb } from '../../src/postgres/pool';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const project = await database
  .insertInto('projects')
  .values({ slug: 'web', name: 'Web', path: 'projects/web', config_digest: 'd' })
  .returning('id')
  .executeTakeFirstOrThrow();

const member = await database
  .insertInto('members')
  .values({ identity: 'iap:ada', email: 'ada@example.com', display_name: 'Ada' })
  .returning('id')
  .executeTakeFirstOrThrow();

/**
 * Inserts a run of the project.
 * @param key The run's trigger key.
 * @returns The run's id.
 */
async function seedRun(key: string): Promise<string> {
  const row = await database
    .insertInto('runs')
    .values({
      project_id: project.id,
      workflow: 'card.answer',
      workflow_fingerprint: 'f',
      release: 'r1',
      trigger_key: key,
      title: 'Question from chat',
      budget_micro_usd: 5_000_000,
      deadline_at: new Date(Date.now() + 3_600_000),
      settings: jsonb({}),
      input: jsonb({}),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

const about = await seedRun('card-1');
const answer = await seedRun('answer:ui:m-1');

const workspace = await database
  .insertInto('chat_threads')
  .values({ member_id: member.id, run_id: null })
  .returning('id')
  .executeTakeFirstOrThrow();

const runThread = await database
  .insertInto('chat_threads')
  .values({ member_id: member.id, run_id: about })
  .returning('id')
  .executeTakeFirstOrThrow();

const messageId = '0195f0a0-0000-7000-8000-0000000000e1';

await database
  .insertInto('chat_messages')
  .values({
    id: messageId,
    thread_id: workspace.id,
    member_id: member.id,
    project_id: project.id,
    body: '@edgar what did last week cost?',
    answer_run_id: answer,
  })
  .execute();

const missing = '019ac8a0-0000-7000-8000-0000000000ff';

const refusals = [
  [
    'chat_threads_member_run_key',
    'error_database_unique_violation',
    sql`INSERT INTO chat_threads (member_id, run_id) VALUES (${member.id}, NULL)`,
  ],
  [
    'chat_threads_member_run_key',
    'error_database_unique_violation',
    sql`INSERT INTO chat_threads (member_id, run_id) VALUES (${member.id}, ${about})`,
  ],
  [
    'chat_threads_member_fkey',
    'error_database_foreign_key_violation',
    sql`INSERT INTO chat_threads (member_id, run_id) VALUES (${missing}, NULL)`,
  ],
  [
    'chat_messages_body_check',
    'error_database_check_violation',
    sql`INSERT INTO chat_messages (id, thread_id, member_id, project_id, body) VALUES (gen_random_uuid(), ${workspace.id}, ${member.id}, ${project.id}, '')`,
  ],
  [
    'chat_messages_body_check',
    'error_database_check_violation',
    sql`INSERT INTO chat_messages (id, thread_id, member_id, project_id, body) VALUES (gen_random_uuid(), ${workspace.id}, ${member.id}, ${project.id}, ${'a'.repeat(4001)})`,
  ],
  [
    'chat_messages_pkey',
    'error_database_unique_violation',
    sql`INSERT INTO chat_messages (id, thread_id, member_id, project_id, body) VALUES (${messageId}, ${workspace.id}, ${member.id}, ${project.id}, 'again')`,
  ],
  [
    'chat_messages_thread_fkey',
    'error_database_foreign_key_violation',
    sql`INSERT INTO chat_messages (id, thread_id, member_id, project_id, body) VALUES (gen_random_uuid(), ${missing}, ${member.id}, ${project.id}, 'hi')`,
  ],
  [
    'chat_messages_project_fkey',
    'error_database_foreign_key_violation',
    sql`INSERT INTO chat_messages (id, thread_id, member_id, project_id, body) VALUES (gen_random_uuid(), ${workspace.id}, ${member.id}, ${missing}, 'hi')`,
  ],
] as const;

describe('the chat tables', () => {
  test.each(refusals)('refuse a bad row by %s (%s)', async (constraint, code, statement) => {
    expect(await runStatement(database, statement)).toMatchObject({
      ok: false,
      error: { code, constraint },
    });
  });

  test('keep a message with who sent it, its text and the run that answers it', async () => {
    const rows = await database
      .selectFrom('chat_messages')
      .select(['thread_id', 'member_id', 'body', 'answer_run_id'])
      .where('id', '=', messageId)
      .execute();
    expect(rows).toEqual([
      {
        thread_id: workspace.id,
        member_id: member.id,
        body: '@edgar what did last week cost?',
        answer_run_id: answer,
      },
    ]);
  });

  test('keep the message when its answer run is purged, and drop a run thread with its run', async () => {
    const purged = await seedRun('card-2');
    const spent = await seedRun('answer:ui:m-2');
    const thread = await database
      .insertInto('chat_threads')
      .values({ member_id: member.id, run_id: purged })
      .returning('id')
      .executeTakeFirstOrThrow();
    const kept = '0195f0a0-0000-7000-8000-0000000000e2';
    await database
      .insertInto('chat_messages')
      .values({
        id: kept,
        thread_id: workspace.id,
        member_id: member.id,
        project_id: project.id,
        body: 'and yesterday?',
        answer_run_id: spent,
      })
      .execute();
    await asOwner(database, (open) =>
      open.deleteFrom('runs').where('id', 'in', [purged, spent]).execute(),
    );
    const message = await database
      .selectFrom('chat_messages')
      .select('answer_run_id')
      .where('id', '=', kept)
      .execute();
    const threads = await database
      .selectFrom('chat_threads')
      .select('id')
      .where('id', 'in', [thread.id, runThread.id])
      .orderBy('created_at')
      .execute();
    expect([message, threads]).toEqual([[{ answer_run_id: null }], [{ id: runThread.id }]]);
  });
});
