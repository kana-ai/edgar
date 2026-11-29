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
  test('queues one unhealthy notice per low spell and logs the folder', async () => {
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
    expect(rows.map((row) => [row.subscriber, row.payload])).toEqual(
      Array.from({ length: 2 }, () => [
        'notifier',
        {
          kind: 'health',
          state: 'unhealthy',
          summary:
            'A worker of EDGAR 0.2.0: /srv/slots has 1.0 GB free, below the floor of 2 GB, so this worker starts no new run until there is more. Runs already going finish.',
        },
      ]),
    );
    expect(lines.filter((line) => line.includes('disk low'))).toHaveLength(2);
    expect(lines.join('\n')).not.toContain('health notice not queued');
  });
});
