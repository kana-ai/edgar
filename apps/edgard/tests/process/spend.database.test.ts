import { microUsd } from '@edgar/core';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { unreachableDatabase } from '../handlers/seed';
import { watchSpend } from '../../src/process/spend';

const fresh: { current?: FreshDatabase } = {};
const unreachable = unreachableDatabase();
const reached = { daily: microUsd.parse(0), monthly: undefined };
const now = () => new Date('2026-11-30T15:04:05Z');

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function current(): FreshDatabase {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current;
}

beforeAll(async () => {
  fresh.current = await freshDatabase(2);
});

afterAll(async () => {
  await unreachable.destroy();
  await fresh.current?.drop();
});

describe('watchSpend', () => {
  test('queues no notice for people for a reached cap, which the Usage page shows', async () => {
    const { database } = current();
    const first = await watchSpend(database, reached, now);
    const second = await watchSpend(database, reached, now);
    expect([first.ok, second.ok]).toEqual([true, true]);
    const rows = await database
      .selectFrom('outbox')
      .select(['dedupe_key', 'payload'])
      .where('dedupe_key', 'like', 'health:spend:%')
      .execute();
    expect(rows).toEqual([]);
  });

  test('returns the failure of a database it cannot read', async () => {
    const watched = await watchSpend(unreachable, reached, now);
    expect(watched.ok ? undefined : watched.error.code).toBe('error_database_unavailable');
  });
});
