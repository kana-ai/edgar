import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { freshDatabase, runStatement } from '../../src/harness';
import { jsonb } from '../../src/postgres/pool';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

await database
  .insertInto('outbox')
  .values({
    subscriber: 'notifier',
    dedupe_key: 'message-1',
    payload: jsonb({ run: 1 }),
    max_attempts: 3,
  })
  .execute();
await database
  .insertInto('owed_writes')
  .values({
    extension: 'tracker',
    target: 'card-1',
    slot: 'status',
    desired: jsonb({ state: 'done' }),
  })
  .execute();

const hash = sql`decode(repeat('ab', 32), 'hex')`;

const refusals = [
  [
    'outbox_dedupe_unique',
    'error_database_unique_violation',
    sql`INSERT INTO outbox (subscriber, dedupe_key, payload, max_attempts) VALUES ('notifier', 'message-1', '{}', 3)`,
  ],
  ['outbox_status_check', 'error_database_check_violation', sql`UPDATE outbox SET status = 'lost'`],
  [
    'outbox_sending_token_check',
    'error_database_check_violation',
    sql`UPDATE outbox SET status = 'sending', lease_expires_at = now()`,
  ],
  [
    'outbox_sending_expiry_check',
    'error_database_check_violation',
    sql`UPDATE outbox SET status = 'sending', lease_token_hash = ${hash}`,
  ],
  [
    'outbox_sending_token_check',
    'error_database_check_violation',
    sql`UPDATE outbox SET lease_token_hash = ${hash}`,
  ],
  [
    'outbox_sending_expiry_check',
    'error_database_check_violation',
    sql`UPDATE outbox SET lease_expires_at = now()`,
  ],
  ['outbox_attempts_check', 'error_database_check_violation', sql`UPDATE outbox SET attempts = 4`],
  ['outbox_thread_check', 'error_database_check_violation', sql`UPDATE outbox SET thread = 'C1:1'`],
  [
    'owed_writes_slot_unique',
    'error_database_unique_violation',
    sql`INSERT INTO owed_writes (extension, target, slot, desired) VALUES ('tracker', 'card-1', 'status', '{}')`,
  ],
  [
    'owed_writes_status_check',
    'error_database_check_violation',
    sql`UPDATE owed_writes SET status = 'lost'`,
  ],
  [
    'owed_writes_version_check',
    'error_database_check_violation',
    sql`UPDATE owed_writes SET delivered_version = 2`,
  ],
  [
    'owed_writes_version_check',
    'error_database_check_violation',
    sql`UPDATE owed_writes SET delivered_version = -1`,
  ],
  [
    'owed_writes_sending_token_check',
    'error_database_check_violation',
    sql`UPDATE owed_writes SET status = 'sending', lease_expires_at = now()`,
  ],
  [
    'owed_writes_sending_expiry_check',
    'error_database_check_violation',
    sql`UPDATE owed_writes SET status = 'sending', lease_token_hash = ${hash}`,
  ],
  [
    'owed_writes_sending_token_check',
    'error_database_check_violation',
    sql`UPDATE owed_writes SET lease_token_hash = ${hash}`,
  ],
  [
    'owed_writes_sending_expiry_check',
    'error_database_check_violation',
    sql`UPDATE owed_writes SET lease_expires_at = now()`,
  ],
  [
    'owed_writes_parent_check',
    'error_database_check_violation',
    sql`UPDATE owed_writes SET parent_id = repeat('a', 301)`,
  ],
  [
    'owed_writes_parent_check',
    'error_database_check_violation',
    sql`UPDATE owed_writes SET parent_id = ''`,
  ],
] as const;

describe('the delivery tables', () => {
  test.each(refusals)('refuse a bad row by %s (%s)', async (constraint, code, statement) => {
    expect(await runStatement(database, statement)).toMatchObject({
      ok: false,
      error: { code, constraint },
    });
  });

  test('take a reply owed under the upstream comment it answers', async () => {
    const reply = await runStatement(
      database,
      sql`INSERT INTO owed_writes (extension, target, slot, desired, parent_id)
        VALUES ('tracker', 'card-3', 'comment:reply:c-1', '"Yes."', ${'c'.repeat(300)})`,
    );
    expect(reply.ok).toBe(true);
  });

  test('take a sending outbox row with its lease, and an owed write marked possibly sent', async () => {
    expect({
      sending: (
        await runStatement(
          database,
          sql`INSERT INTO outbox (subscriber, dedupe_key, payload, max_attempts, status, lease_token_hash, lease_expires_at)
            VALUES ('notifier', 'message-2', '{}', 3, 'sending', ${hash}, now())`,
        )
      ).ok,
      owed: (
        await runStatement(
          database,
          sql`INSERT INTO owed_writes (extension, target, slot, desired, possibly_sent, version)
            VALUES ('tracker', 'card-2', 'status', '{}', true, 2)`,
        )
      ).ok,
    }).toEqual({ sending: true, owed: true });
  });

  test('index the dead messages, failed writes and parked runs the health counters count', async () => {
    const names = ['outbox_dead_index', 'owed_writes_failed_index', 'runs_parked_index'];
    const indexes = await sql<{ definition: string }>`
      SELECT indexdef AS definition FROM pg_indexes
      WHERE indexname IN (${sql.join(names)}) ORDER BY indexname`.execute(database);
    expect(indexes.rows.map((row) => row.definition)).toEqual([
      "CREATE INDEX outbox_dead_index ON public.outbox USING btree (ready_at) WHERE (status = 'dead'::text)",
      "CREATE INDEX owed_writes_failed_index ON public.owed_writes USING btree (updated_at) WHERE (status = 'failed'::text)",
      "CREATE INDEX runs_parked_index ON public.runs USING btree (id) WHERE (status = 'parked'::text)",
    ]);
  });
});
