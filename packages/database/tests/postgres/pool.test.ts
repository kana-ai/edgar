import { describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import {
  createDatabase,
  defaultSessionLimits,
  jsonb,
  parseSafeInteger,
  sessionOptions,
} from '../../src/postgres/pool';
import { DatabaseURL } from '../../src/postgres/url';

const settings = {
  ...defaultSessionLimits,
  url: DatabaseURL.parse('postgres://edgar@127.0.0.1:1/edgar'),
};

describe('the pool', () => {
  test('starts every connection with its limits and UTC', () => {
    expect(sessionOptions(settings).split(' -c ')).toEqual([
      '-c statement_timeout=5000',
      'lock_timeout=2000',
      'idle_in_transaction_session_timeout=10000',
      'TimeZone=UTC',
    ]);
  });

  test('parses int8 as a number and throws past the safe range', () => {
    expect(parseSafeInteger('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => parseSafeInteger('9007199254740992')).toThrow();
  });

  test('binds jsonb as one JSON string, not a Postgres array', async () => {
    const database = createDatabase(settings);
    const compiled = sql`SELECT ${jsonb([1, 2])}`.compile(database);
    await database.destroy();
    expect({ sql: compiled.sql, parameters: compiled.parameters }).toEqual({
      sql: 'SELECT $1::jsonb',
      parameters: ['[1,2]'],
    });
  });
});
