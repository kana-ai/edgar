import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { retrust } from '../../src/feeds/retrust';
import { seedProject } from '../seed';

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

describe('retrust of a run moved to a project that reads no feed of its mount', () => {
  test('decides its trust again by the rules of the feed that still owns it, in the project it came from', async () => {
    const home = await seedProject(database());
    const away = await seedProject(database());
    await database()
      .insertInto('feeds')
      .values({
        project_id: home,
        extension: 'acme-scanner',
        name: 'findings',
        settings: jsonb({ workflow: 'card.to-pr', tracker: 'none' }),
        poll_seconds: 60,
      })
      .execute();
    const settings = {
      mode: 'feeder_outside',
      feed: 'findings',
      feed_project: home,
      tracker: 'none',
      intake: { author: { id: 'author-1', email: 'team@example.com' } },
    };
    const live = {
      access: { grants: [{ email: 'team@example.com', role: 'operator' as const }], bots: [] },
      kinds: new Map([['acme-scanner', 'acme-scanner']]),
    };
    const decided = await transaction(database(), async (open) =>
      ok(await retrust(open, { project_id: away, settings }, { trust: 'outside' }, live)),
    );
    expect(decided).toMatchObject(
      ok({ ok: true, value: { changed: true, settings: { mode: 'feeder_team' } } }),
    );
  });
});
