import { describe, expect, test } from 'bun:test';
import type { QueryRows } from '../../src/postgres/connection';
import { validateDatabase } from '../../src/postgres/validation';

function fakeDatabase(
  version: string,
  extensions: readonly { name: string; installed: string | null }[],
): QueryRows {
  return (sql) =>
    Promise.resolve(
      sql.startsWith('show')
        ? [{ server_version_num: version }]
        : extensions.map((row) => ({
            name: row.name,
            default_version: '1.0',
            installed_version: row.installed,
          })),
    );
}

describe('validateDatabase', () => {
  test('accepts Postgres 18 with both extensions', async () => {
    const result = await validateDatabase(
      fakeDatabase('180001', [
        { name: 'pg_search', installed: '0.27.0' },
        { name: 'vector', installed: null },
      ]),
    );
    expect(result).toEqual({
      ok: true,
      value: {
        majorVersion: 18,
        extensions: [
          { name: 'pg_search', version: '0.27.0', installed: true },
          { name: 'vector', version: '1.0', installed: false },
        ],
      },
    });
  });

  test('refuses an old server and a missing extension', async () => {
    const result = await validateDatabase(
      fakeDatabase('170004', [{ name: 'vector', installed: null }]),
    );
    expect(result).toMatchObject({
      ok: false,
      error: [{ code: 'error_database_too_old' }, { code: 'error_database_extension_missing' }],
    });
  });

  test('refuses rows it cannot read', async () => {
    const result = await validateDatabase(() => Promise.resolve([{ unexpected: true }]));
    expect(result).toMatchObject({ ok: false, error: [{ code: 'error_database_unreadable' }] });
  });
});
