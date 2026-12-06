import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { reportLow } from '../../src/process/disk';
import { createLogger } from '../../src/process/logger';

const fresh: { current?: FreshDatabase } = {};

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
  await fresh.current?.drop();
});

describe('reportLow', () => {
  test('queues no notice for people on a low spell, and logs the folder each time', async () => {
    const lines: string[] = [];
    const logger = createLogger((line) => {
      lines.push(line);
    });
    const { database } = current();
    const low = { path: '/srv/slots', freeGb: 1, floorGb: 2 };
    await reportLow(database, '0.2.0', low, logger);
    await reportLow(database, '0.2.0', low, logger);
    const rows = await database
      .selectFrom('outbox')
      .select(['subscriber', 'payload'])
      .where('dedupe_key', 'like', 'health:disk:%')
      .execute();
    expect(rows).toEqual([]);
    expect(lines.filter((line) => line.includes('disk low'))).toHaveLength(2);
    expect(lines.join('\n')).not.toContain('health notice not queued');
  });
});
