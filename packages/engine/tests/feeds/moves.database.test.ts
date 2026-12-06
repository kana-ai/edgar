import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, type RunId } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { oweCardMove } from '../../src/feeds/moves';
import { seedProject, seedRun } from '../seed';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function database(): FreshDatabase['database'] {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current.database;
}

beforeAll(async () => {
  fresh.current = await freshDatabase();
});

afterAll(async () => {
  await fresh.current?.drop();
});

/**
 * Seeds a project whose `findings` feed of the acme-scanner mount moves its cards through the states it names, and a run of that feed moved to another project that reads no feed of the mount.
 * @returns The run and its card.
 */
async function movedRun(): Promise<{ run: RunId; card: string }> {
  const home = await seedProject(database());
  const elsewhere = await seedProject(database());
  const statuses = { working: 'In Progress', done: 'Done' };
  await database()
    .insertInto('feeds')
    .values({
      project_id: home,
      extension: 'acme-scanner',
      name: 'findings',
      settings: jsonb({ workflow: 'card.to-pr', tracker: 'none', statuses }),
      poll_seconds: 60,
    })
    .execute();
  const run = await seedRun(database(), elsewhere);
  const card = `finding-${crypto.randomUUID()}`;
  const settings = { mode: 'feeder_team', feed: 'findings', feed_project: home, tracker: 'none' };
  await database()
    .updateTable('runs')
    .set({ ticket: card, settings: jsonb(settings) })
    .where('id', '=', run)
    .execute();
  return { run, card };
}

describe('a run moved to a project that reads no feed of its mount', () => {
  test("moves its card by the owning feed's states", async () => {
    const { run, card } = await movedRun();
    await transaction(database(), async (open) => {
      await oweCardMove(open, run, card, 'working');
      return ok(undefined);
    });
    const owed = await database()
      .selectFrom('owed_writes')
      .select(['extension', 'target', 'desired'])
      .where('run_id', '=', run)
      .where('slot', '=', 'status')
      .executeTakeFirst();
    expect(owed).toMatchObject({ extension: 'acme-scanner', target: card });
    expect(owed?.desired).toContain('In Progress');
  });
});
