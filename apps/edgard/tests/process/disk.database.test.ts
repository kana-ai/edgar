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
  test('queues one notice for the admins per folder and day, however many low spells, and logs the folder each time', async () => {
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
      .select(['subscriber', 'dedupe_key', 'payload'])
      .where('dedupe_key', 'like', 'health:disk:%')
      .execute();
    expect(rows).toEqual([
      {
        subscriber: 'notifier',
        dedupe_key: `health:disk:/srv/slots:${new Date().toISOString().slice(0, 10)}`,
        payload: {
          kind: 'health',
          state: 'unhealthy',
          summary:
            'A worker of EDGAR 0.2.0: /srv/slots has 1.0 GB free, below the floor of 2 GB, so this worker starts no new run until there is more. Runs already going finish.',
        },
      },
    ]);
    expect(lines.filter((line) => line.includes('disk low'))).toHaveLength(2);
    expect(lines.join('\n')).not.toContain('health notice not queued');
  });
});
