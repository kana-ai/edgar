import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import * as noLending from '../../migrations/0042_no_lending';
import * as credentialHints from '../../migrations/0044_credential_hints';
import { freshDatabase, runStatement } from '../../src/harness';
import { openMigrationDatabase } from '../../src/migrate/run';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const member = await database
  .insertInto('members')
  .values({ identity: 'ada', email: 'ada@example.com', display_name: 'Ada' })
  .returning('id')
  .executeTakeFirstOrThrow();

const sealed = Buffer.alloc(40, 1);

const refusals = [
  [
    'credentials_limited_check',
    'error_database_check_violation',
    sql`INSERT INTO credentials (member_id, provider, kind, sealed, state) VALUES (${member.id}, 'anthropic', 'api_key', ${sealed}, 'limited')`,
  ],
  [
    'credentials_sealed_check',
    'error_database_check_violation',
    sql`INSERT INTO credentials (member_id, provider, kind, sealed) VALUES (${member.id}, 'anthropic', 'api_key', ${Buffer.alloc(8)})`,
  ],
  [
    'credentials_state_check',
    'error_database_check_violation',
    sql`INSERT INTO credentials (member_id, provider, kind, sealed, state) VALUES (${member.id}, 'anthropic', 'api_key', ${sealed}, 'lost')`,
  ],
  [
    'credentials_hint_check',
    'error_database_check_violation',
    sql`INSERT INTO credentials (member_id, provider, kind, sealed, hint) VALUES (${member.id}, 'anthropic', 'subscription', ${sealed}, '4F2a')`,
  ],
  [
    'credentials_hint_check',
    'error_database_check_violation',
    sql`INSERT INTO credentials (member_id, provider, kind, sealed, hint) VALUES (${member.id}, 'anthropic', 'api_key', ${sealed}, '4F2a9')`,
  ],
  [
    'credentials_member_fkey',
    'error_database_foreign_key_violation',
    sql`INSERT INTO credentials (member_id, provider, kind, sealed) VALUES ('019ac8a0-0000-7000-8000-0000000000ff', 'anthropic', 'api_key', ${sealed})`,
  ],
] as const;

describe('the credentials table', () => {
  test.each(refusals)('refuses a bad row by %s (%s)', async (constraint, code, statement) => {
    expect(await runStatement(database, statement)).toMatchObject({
      ok: false,
      error: { code, constraint },
    });
  });

  test('takes an OpenAI subscription, a ChatGPT login', async () => {
    expect(
      await runStatement(
        database,
        sql`INSERT INTO credentials (member_id, provider, kind, sealed) VALUES (${member.id}, 'openai', 'subscription', ${sealed})`,
      ),
    ).toMatchObject({ ok: true });
  });

  test("lets the application role change a credential's state and sealed value only, never its owner or kind", async () => {
    const rights = await sql<{ column: string; updates: boolean }>`
      SELECT attname AS column, has_column_privilege('edgar_application', 'credentials', attname, 'UPDATE') AS updates
      FROM pg_attribute WHERE attrelid = 'credentials'::regclass AND attnum > 0 AND NOT attisdropped
      ORDER BY attname`.execute(database);
    expect(rights.rows.filter((row) => row.updates).map((row) => row.column)).toEqual([
      'last_checked_at',
      'limited_until',
      'sealed',
      'state',
      'updated_at',
    ]);
  });

  test('the 0042 migration drops the lent flag and keeps every credential', async () => {
    await using migration = openMigrationDatabase(fresh.url);
    await noLending.down(migration);
    const added = await sql<{ id: string }>`
      INSERT INTO credentials (member_id, provider, kind, sealed, lent)
      VALUES (${member.id}, 'anthropic', 'api_key', ${sealed}, true) RETURNING id`.execute(
      migration,
    );
    await noLending.up(migration);
    const lent = await sql<{ column: string }>`
      SELECT attname AS column FROM pg_attribute
      WHERE attrelid = 'credentials'::regclass AND attname = 'lent' AND NOT attisdropped`.execute(
      database,
    );
    const kept = await database
      .selectFrom('credentials')
      .select('kind')
      .where(
        'id',
        'in',
        added.rows.map((row) => row.id),
      )
      .execute();
    expect([lent.rows, kept]).toEqual([[], [{ kind: 'api_key' }]]);
  });

  test('the 0044 migration adds an empty hint to every credential stored before, and down drops it', async () => {
    await using migration = openMigrationDatabase(fresh.url);
    await credentialHints.down(migration);
    const before = await sql<{ id: string }>`
      INSERT INTO credentials (member_id, provider, kind, sealed)
      VALUES (${member.id}, 'anthropic', 'api_key', ${sealed}) RETURNING id`.execute(migration);
    await credentialHints.up(migration);
    const kept = await database
      .selectFrom('credentials')
      .select(['kind', 'hint'])
      .where(
        'id',
        'in',
        before.rows.map((row) => row.id),
      )
      .execute();
    expect(kept).toEqual([{ kind: 'api_key', hint: null }]);
  });
});
