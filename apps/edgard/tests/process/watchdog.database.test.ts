import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { unreachableDatabase } from '../handlers/seed';
import { createLogger } from '../../src/process/logger';
import { reportRestart } from '../../src/process/watchdog';

const fresh: { current?: FreshDatabase } = {};
const unreachable = unreachableDatabase();

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function current(): FreshDatabase {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current;
}

/**
 * Builds a logger whose lines a test reads back.
 * @returns The logger and its lines.
 */
function recorded() {
  const lines: string[] = [];
  const logger = createLogger((line) => {
    lines.push(line);
  });
  return { logger, lines };
}

beforeAll(async () => {
  fresh.current = await freshDatabase(2);
});

afterAll(async () => {
  await unreachable.destroy();
  await fresh.current?.drop();
});

describe('reportRestart', () => {
  test('queues one unhealthy notice per worker the watchdog killed, however often a start reads it', async () => {
    const { logger, lines } = recorded();
    const { database } = current();
    await reportRestart(database, '0.2.0', '592f0770dca1469f9bc25faa40fe5430', logger);
    await reportRestart(database, '0.2.0', '592f0770dca1469f9bc25faa40fe5430', logger);
    await reportRestart(database, '0.2.0', '7af08ac9d91d4997b54487efb97b41f9', logger);
    const rows = await database
      .selectFrom('outbox')
      .select(['subscriber', 'payload'])
      .where('dedupe_key', 'like', 'health:watchdog:%')
      .execute();
    expect(rows.map((row) => [row.subscriber, row.payload])).toEqual(
      Array.from({ length: 2 }, () => [
        'notifier',
        {
          kind: 'health',
          state: 'unhealthy',
          summary:
            'A worker of EDGAR 0.2.0 was restarted because it stopped answering its watchdog.',
        },
      ]),
    );
    expect(lines.filter((line) => line.includes('restarted by the watchdog'))).toHaveLength(3);
    expect(lines.join('\n')).not.toContain('health notice not queued');
  });

  test('only logs a notice it cannot queue', async () => {
    const { logger, lines } = recorded();
    await reportRestart(unreachable, '0.2.0', '592f0770dca1469f9bc25faa40fe5430', logger);
    expect(lines.filter((line) => line.includes('health notice not queued'))).toHaveLength(1);
  });
});
