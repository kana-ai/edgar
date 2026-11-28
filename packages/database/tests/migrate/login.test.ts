import { secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import { provisionApplicationLogin } from '../../src/migrate/login';

const statements: string[] = [];

const owner = new Kysely<unknown>({
  log: (event) => {
    statements.push(event.query.sql);
  },
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (database) => new PostgresIntrospector(database),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});

const password = 'Ab3_-xYz9QwErTyU1234';

describe('provisionApplicationLogin', () => {
  test.each([
    ['a value that is not a URL', 'not a url', 'error_database_url_invalid'],
    [
      'the owner user',
      `postgres://edgar:${password}@127.0.0.1:54329/edgar`,
      'error_database_application_user',
    ],
    [
      'no password',
      'postgres://edgar_application@127.0.0.1:54329/edgar',
      'error_database_application_password',
    ],
    [
      'a short password',
      'postgres://edgar_application:short@127.0.0.1:54329/edgar',
      'error_database_application_password',
    ],
    [
      'a quote in the password',
      `postgres://edgar_application:${password}%27x@127.0.0.1:54329/edgar`,
      'error_database_application_password',
    ],
  ])('refuses %s without echoing the URL', async (_case, url, code) => {
    const refused = await provisionApplicationLogin(owner, secret.parse(url));
    expect(refused).toMatchObject({ ok: false, error: { code } });
    expect(JSON.stringify(refused).includes(password)).toBe(false);
  });

  test('provisions an application URL by its SCRAM verifier, never sending the password', async () => {
    const url = `postgres://edgar_application:${password}@127.0.0.1:54329/edgar`;
    statements.length = 0;
    expect(await provisionApplicationLogin(owner, secret.parse(url))).toEqual({
      ok: true,
      value: undefined,
    });
    expect({
      verifier: statements.some((statement) =>
        statement.startsWith(`ALTER ROLE "edgar_application" LOGIN PASSWORD 'SCRAM-SHA-256$4096:`),
      ),
      plaintext: statements.some((statement) => statement.includes(password)),
    }).toEqual({ verifier: true, plaintext: false });
  });
});
