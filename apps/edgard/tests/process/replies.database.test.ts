import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createLogger } from '../../src/process/logger';
import { reportHeard, reportStop } from '../../src/process/replies';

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

describe('reportStop', () => {
  test('queues no notice for an outage that heals on its own, and never logs a failure', async () => {
    const lines: string[] = [];
    const logger = createLogger((line) => {
      lines.push(line);
    });
    const { database } = current();
    await reportStop(database, { release: '0.2.0', service: 'Slack' }, 'error_slack_auth', logger);
    await reportStop(database, { release: '0.2.0', service: 'Teamchat' }, undefined, logger);
    const rows = await database
      .selectFrom('outbox')
      .select(['subscriber', 'dedupe_key', 'payload'])
      .where('dedupe_key', 'like', 'health:replies:0.2.0:%')
      .orderBy('id')
      .execute();
    expect(rows).toEqual([]);
    expect(lines.join('\n')).not.toContain('health notice not queued');
  });
});

describe('reportHeard', () => {
  test('queues no notice that the worker hears Slack again', async () => {
    const { database } = current();
    await reportHeard(
      database,
      { release: '0.3.0', service: 'Slack' },
      createLogger(() => undefined),
    );
    const rows = await database
      .selectFrom('outbox')
      .select('payload')
      .where('dedupe_key', 'like', 'health:replies:0.3.0:%')
      .execute();
    expect(rows).toEqual([]);
  });
});
