import { memberId } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { markSeen } from '../../src/request/seen';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const row = await database
  .insertInto('members')
  .values({ identity: 'subject-ada', email: 'ada@example.com', display_name: 'Ada' })
  .returning('id')
  .executeTakeFirstOrThrow();
const ada = memberId.parse(row.id);

/**
 * Sets when Ada was last seen, some minutes ago, or never.
 * @param minutes How many minutes ago, or null for never.
 * @returns Nothing.
 */
async function seenAgo(minutes: number | null): Promise<void> {
  await database
    .updateTable('members')
    .set({
      last_seen_at: minutes === null ? null : sql<Date>`now() - make_interval(mins => ${minutes})`,
    })
    .where('id', '=', ada)
    .execute();
}

/**
 * Reads how many minutes ago Ada was last seen, rounded, never below zero: the mark is written a moment after the read's transaction began, so the gap can be a hair under zero.
 * @returns The minutes, or null when never.
 */
async function minutesSinceSeen(): Promise<number | null> {
  const read = await database
    .selectFrom('members')
    .select(sql<number | null>`extract(epoch from now() - last_seen_at)::float8`.as('ago'))
    .where('id', '=', ada)
    .executeTakeFirstOrThrow();
  return read.ago === null ? null : Math.max(0, Math.round(read.ago / 60));
}

describe('markSeen', () => {
  test('records a member never seen, leaves one seen a minute ago, and records one seen ten minutes ago', async () => {
    const minutes: (number | null)[] = [];
    for (const before of [null, 1, 10]) {
      await seenAgo(before);
      const marked = await markSeen(database, ada);
      expect(marked.ok).toBe(true);
      minutes.push(await minutesSinceSeen());
    }
    expect(minutes).toEqual([0, 1, 0]);
  });
});
