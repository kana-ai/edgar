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
  test('queues one unhealthy notice per outage, naming the chat service and the code and never logging a failure', async () => {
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
    expect(rows.map((row) => [row.subscriber, row.payload])).toEqual([
      [
        'notifier',
        {
          kind: 'health',
          state: 'unhealthy',
          summary:
            'A worker of EDGAR 0.2.0 stopped hearing Slack (error_slack_auth), so answers and asks in Slack wait. It listens again on its own, waiting up to 10 minutes between tries.',
        },
      ],
      [
        'notifier',
        {
          kind: 'health',
          state: 'unhealthy',
          summary:
            'A worker of EDGAR 0.2.0 stopped hearing Teamchat, so answers and asks in Teamchat wait. It listens again on its own, waiting up to 10 minutes between tries.',
        },
      ],
    ]);
    expect(lines.join('\n')).not.toContain('health notice not queued');
  });
});

describe('reportHeard', () => {
  test('queues a notice that the worker hears Slack again', async () => {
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
    expect(rows.map((row) => row.payload)).toEqual([
      {
        kind: 'health',
        state: 'unhealthy',
        summary:
          'A worker of EDGAR 0.3.0 hears Slack again, so answers and asks in Slack go through.',
      },
    ]);
  });
});
