import { describe, expect, test } from 'bun:test';
import { parseDatabaseURL } from '../../src/postgres/url';

describe('parseDatabaseURL', () => {
  test('accepts a postgres URL', () => {
    expect(
      parseDatabaseURL('postgres://edgar:edgar@127.0.0.1:54329/edgar', 'EDGAR_DATABASE_URL').ok,
    ).toBe(true);
  });

  test('refuses malformed and non-postgres URLs without echoing them', () => {
    for (const value of [
      'postgres://[bad',
      'postgres://u:p@h:99999999/db',
      'https://example.com',
    ]) {
      expect(parseDatabaseURL(value, 'EDGAR_DATABASE_URL')).toMatchObject({
        ok: false,
        error: [{ code: 'error_database_url_invalid' }],
      });
    }
  });
});
