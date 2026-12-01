import { localScope } from '@edgar/access';
import { memberId } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { createFindName } from '../../src/handlers/access';
import { contextOf } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const findName = createFindName(database);

describe('createFindName', () => {
  test("reads a member's display name, else their email, and names the local principal local", async () => {
    const row = await database
      .insertInto('members')
      .values({ identity: 'iap:ada', email: 'ada@example.com', display_name: 'Ada' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const ada = await contextOf(
      'ada@example.com',
      { default_role: 'viewer' },
      memberId.parse(row.id),
    );
    const ghost = await contextOf('ghost@example.com', { default_role: 'viewer' });
    expect(await findName(ada.scope)).toEqual({ ok: true, value: 'Ada' });
    expect(await findName(ghost.scope)).toEqual({ ok: true, value: 'ghost@example.com' });
    expect(await findName(localScope())).toEqual({ ok: true, value: 'local' });
  });
});
