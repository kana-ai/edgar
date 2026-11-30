import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { memberId } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { holdClaims, holdState, releaseClaims } from '../../src/store/hold';
import { runningRun } from '../seed';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function database(): FreshDatabase['database'] {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current.database;
}

beforeAll(async () => {
  fresh.current = await freshDatabase();
});

afterAll(async () => {
  await fresh.current?.drop();
});

describe('claim holds', () => {
  test('hold, a second hold, release and a second release, with who, why and the runs still going', async () => {
    const row = await database()
      .insertInto('members')
      .values({ identity: 'id-ada', email: 'ada@example.com', display_name: 'Ada' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const ada = memberId.parse(row.id);
    await runningRun(database());
    const first = await transaction(database(), (open) => holdClaims(open, ada, 'Deploying'));
    const again = await transaction(database(), (open) => holdClaims(open, null, null));
    const during = await holdState(database());
    const released = await transaction(database(), (open) => releaseClaims(open, null));
    const twice = await transaction(database(), (open) => releaseClaims(open, null));
    const after = await holdState(database());
    expect([first.ok, again, during, released.ok, twice, after]).toMatchObject([
      true,
      { ok: false, error: { code: 'error_claims_held', kind: 'conflict' } },
      { open: { by: 'Ada', reason: 'Deploying' }, active: 1 },
      true,
      { ok: false, error: { code: 'error_claims_not_held', kind: 'not_found' } },
      { open: undefined, active: 1 },
    ]);
  });

  test("names the server for a hold through the server's own command line, with no reason", async () => {
    await transaction(database(), (open) => holdClaims(open, null, null));
    const state = await holdState(database());
    await transaction(database(), (open) => releaseClaims(open, null));
    expect(state.open).toMatchObject({ by: 'the server', reason: null });
  });
});
