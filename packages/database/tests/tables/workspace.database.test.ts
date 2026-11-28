import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { freshDatabase, runStatement } from '../../src/harness';
import { jsonb } from '../../src/postgres/pool';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const member = await database
  .insertInto('members')
  .values({ identity: 'subject-1', email: 'one@example.com', display_name: 'One' })
  .returning('id')
  .executeTakeFirstOrThrow();

await database
  .insertInto('projects')
  .values({ slug: 'web', name: 'Web', path: 'projects/web', config_digest: 'd' })
  .execute();
await database
  .insertInto('config_generations')
  .values({ hash: 'h1', files: jsonb({}), extensions: jsonb([]), loaded_by: 'start' })
  .execute();
await database
  .insertInto('settings_changes')
  .values({
    member_id: member.id,
    file: 'edgar.toml',
    before_hash: 'a',
    after_hash: 'b',
    diff: '+x',
  })
  .execute();

const refusals = [
  {
    constraint: 'projects_slug_check',
    code: 'error_database_check_violation',
    statement: sql`INSERT INTO projects (slug, name, path, config_digest) VALUES ('Bad Slug', 'x', 'x', 'd')`,
  },
  {
    constraint: 'projects_archived_check',
    code: 'error_database_check_violation',
    statement: sql`UPDATE projects SET archived_at = created_at - interval '1 day'`,
  },
  {
    constraint: 'projects_slug_unique',
    code: 'error_database_unique_violation',
    statement: sql`INSERT INTO projects (slug, name, path, config_digest) VALUES ('web', 'x', 'x', 'd')`,
  },
  {
    constraint: 'members_email_check',
    code: 'error_database_check_violation',
    statement: sql`INSERT INTO members (identity, email, display_name) VALUES ('s2', 'Two@example.com', 'Two')`,
  },
  {
    constraint: 'members_archived_check',
    code: 'error_database_check_violation',
    statement: sql`UPDATE members SET archived_at = created_at - interval '1 day'`,
  },
  {
    constraint: 'members_identity_unique',
    code: 'error_database_unique_violation',
    statement: sql`INSERT INTO members (identity, email, display_name) VALUES ('subject-1', 'x@example.com', 'X')`,
  },
  {
    constraint: 'members_email_unique',
    code: 'error_database_unique_violation',
    statement: sql`INSERT INTO members (identity, email, display_name) VALUES ('subject-2', 'one@example.com', 'Again')`,
  },
  {
    constraint: 'config_generations_hash_unique',
    code: 'error_database_unique_violation',
    statement: sql`INSERT INTO config_generations (hash, files, extensions, loaded_by) VALUES ('h1', '{}', '[]', 'cli')`,
  },
  {
    constraint: 'config_generations_files_check',
    code: 'error_database_check_violation',
    statement: sql`INSERT INTO config_generations (hash, files, extensions, loaded_by) VALUES ('h2', '[]', '[]', 'cli')`,
  },
  {
    constraint: 'config_generations_extensions_check',
    code: 'error_database_check_violation',
    statement: sql`INSERT INTO config_generations (hash, files, extensions, loaded_by) VALUES ('h3', '{}', '{}', 'cli')`,
  },
  {
    constraint: 'config_generations_loaded_by_check',
    code: 'error_database_check_violation',
    statement: sql`INSERT INTO config_generations (hash, files, extensions, loaded_by) VALUES ('h4', '{}', '[]', 'someone')`,
  },
  {
    constraint: 'settings_changes_diff_check',
    code: 'error_database_check_violation',
    statement: sql`INSERT INTO settings_changes (member_id, file, before_hash, after_hash, diff) VALUES (${member.id}, 'f', 'a', 'b', repeat('x', 65537))`,
  },
  {
    constraint: 'settings_changes_member_fkey',
    code: 'error_database_foreign_key_violation',
    statement: sql`INSERT INTO settings_changes (member_id, file, before_hash, after_hash, diff) VALUES (uuidv7(), 'f', 'a', 'b', '')`,
  },
];

describe('the workspace tables', () => {
  test.each(refusals)(
    'refuse a bad row by $constraint',
    async ({ constraint, code, statement }) => {
      expect(await runStatement(database, statement)).toMatchObject({
        ok: false,
        error: { code, constraint },
      });
    },
  );

  test('let an archived slug and identity be taken again', async () => {
    const archived = await runStatement(
      database,
      sql`
      WITH archived AS (UPDATE projects SET archived_at = now() WHERE slug = 'web' RETURNING slug)
      INSERT INTO projects (slug, name, path, config_digest) SELECT 'web-next', 'x', 'x', 'd' FROM archived`,
    );
    const reused = await runStatement(
      database,
      sql`INSERT INTO projects (slug, name, path, config_digest) VALUES ('web', 'Web', 'projects/web', 'd')`,
    );
    expect({ archived: archived.ok, reused: reused.ok }).toEqual({ archived: true, reused: true });
  });

  test('keep settings changes append-only, even for the owner', async () => {
    expect({
      updated: await runStatement(database, sql`UPDATE settings_changes SET diff = 'y'`),
      deleted: await runStatement(database, sql`DELETE FROM settings_changes`),
      truncated: await runStatement(database, sql`TRUNCATE settings_changes`),
    }).toMatchObject({
      updated: { ok: false, error: { code: 'error_database_append_only', vendorCode: '0A000' } },
      deleted: { ok: false, error: { code: 'error_database_append_only' } },
      truncated: { ok: false, error: { code: 'error_database_append_only' } },
    });
  });

  test.each([
    'DELETE FROM projects',
    'DELETE FROM members',
    'UPDATE settings_changes SET diff = diff',
  ])('refuse the application role: %s', async (statement) => {
    expect(await runStatement(database, sql.raw(statement), 'application')).toMatchObject({
      ok: false,
      error: { code: 'error_database_permission_denied', vendorCode: '42501' },
    });
  });

  test('let the application role read and write projects', async () => {
    const written = await runStatement(
      database,
      sql`INSERT INTO projects (slug, name, path, config_digest) VALUES ('api', 'API', 'projects/api', 'd') RETURNING slug`,
      'application',
    );
    expect(written).toMatchObject({ ok: true, value: { rows: [{ slug: 'api' }] } });
  });
});
