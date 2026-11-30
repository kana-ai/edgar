import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { warnStranded } from '../../src/process/launch';
import { seedProject, seedRun } from '../handlers/seed';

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
  fresh.current = await freshDatabase();
});

afterAll(async () => {
  await fresh.current?.drop();
});

/**
 * Collects what a logger was told.
 * @returns The logger and its lines.
 */
function recording() {
  const lines: { level: string; message: string; fields?: Readonly<Record<string, unknown>> }[] =
    [];
  const logger = {
    log: (level: string, message: string, fields?: Readonly<Record<string, unknown>>) => {
      lines.push(fields === undefined ? { level, message } : { level, message, fields });
    },
  };
  return { logger, lines };
}

describe('warnStranded', () => {
  test('says nothing while every unfinished run has a workflow this worker runs', async () => {
    const { database } = current();
    await seedRun(database, await seedProject(database, 'kept'));
    const { logger, lines } = recording();
    await warnStranded(database, ['card.flow', 'card.gone'], logger);
    expect(lines).toEqual([]);
  });

  test('warns once with each workflow no worker of this release runs, its count and run ids', async () => {
    const { database } = current();
    const run = await seedRun(database, await seedProject(database, 'stranded'));
    await database
      .updateTable('runs')
      .set({ workflow: 'card.gone' })
      .where('id', '=', run)
      .execute();
    const { logger, lines } = recording();
    await warnStranded(database, ['card.flow'], logger);
    expect(lines).toEqual([
      {
        level: 'warn',
        message: 'runs stranded',
        fields: {
          workflows: [{ workflow: 'card.gone', count: 1, runs: [run] }],
          fix: 'No worker of this release runs these workflows, so their runs wait forever. Start a worker of a release that runs them, or stop each run with edgar runs stop.',
        },
      },
    ]);
  });
});
