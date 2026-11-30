import { afterAll, describe, expect, test } from 'bun:test';
import { microUsd } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { spendState } from '../../src/budget/caps';
import { seedSpend } from '../seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(async () => {
  await fresh.drop();
});

describe('spendState', () => {
  test('sums the spend of the UTC day and month, leaves out older spend, and holds once a cap is reached', async () => {
    await seedSpend(database, 3_000_000, sql<Date>`now()`);
    await seedSpend(
      database,
      5_000_000,
      sql<Date>`date_trunc('month', now(), 'UTC') - interval '1 second'`,
    );
    const uncapped = await spendState(database, { daily: undefined, monthly: undefined });
    const capped = await spendState(database, {
      daily: microUsd.parse(3_000_000),
      monthly: microUsd.parse(10_000_000),
    });
    const under = await spendState(database, {
      daily: microUsd.parse(3_000_001),
      monthly: undefined,
    });
    expect(uncapped).toEqual({
      ok: true,
      value: {
        daily: { cap: undefined, spent: microUsd.parse(3_000_000) },
        monthly: { cap: undefined, spent: microUsd.parse(3_000_000) },
        held: false,
      },
    });
    expect(capped).toEqual({
      ok: true,
      value: {
        daily: { cap: microUsd.parse(3_000_000), spent: microUsd.parse(3_000_000) },
        monthly: { cap: microUsd.parse(10_000_000), spent: microUsd.parse(3_000_000) },
        held: true,
      },
    });
    expect(under.ok && under.value.held).toBe(false);
  });
});
