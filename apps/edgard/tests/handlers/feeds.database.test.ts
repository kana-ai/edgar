import { memberId } from '@edgar/core';
import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { createCardsRun, createFeedsPause, createFeedsResume } from '../../src/handlers/feeds';
import { contextOf, seedProject } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(async () => {
  await fresh.drop();
});

const pause = createFeedsPause({ database });
const resume = createFeedsResume({ database });
const run = createCardsRun({ database });
const member = await database
  .insertInto('members')
  .values({ identity: 'admin-identity', email: 'admin@example.com', display_name: 'Admin' })
  .returning('id')
  .executeTakeFirstOrThrow();
const admin = await contextOf(
  'admin@example.com',
  { default_role: 'admin' },
  memberId.parse(member.id),
);
const acme = await seedProject(database, 'acme');
await seedProject(database, 'gone');
await database
  .updateTable('projects')
  .set((update) => ({ archived_at: update.ref('created_at') }))
  .where('slug', '=', 'gone')
  .execute();
const feed = await database
  .insertInto('feeds')
  .values({
    project_id: acme,
    extension: 'linear',
    name: 'cards',
    settings: jsonb({ workflow: 'card.to-pr', tracker: 'none' }),
    poll_seconds: 60,
  })
  .returning('id')
  .executeTakeFirstOrThrow();
await database.insertInto('cursors').values({ feed_id: feed.id, position: 'p-1' }).execute();

/**
 * Reads the feed's status and its cursor's place.
 * @returns The status and the position.
 */
async function feedState() {
  return database
    .selectFrom('feeds')
    .innerJoin('cursors', 'cursors.feed_id', 'feeds.id')
    .select(['feeds.status', 'cursors.position'])
    .where('feeds.id', '=', feed.id)
    .executeTakeFirstOrThrow();
}

describe('the feed handlers', () => {
  test('pause a feeder of a mount and resume it, its place kept', async () => {
    const target = { projectId: 'acme', mountId: 'linear' };
    const paused = await pause(target, admin);
    const whilePaused = await feedState();
    const refused = await run({ projectId: 'acme', cardId: 'ENG-1', mount: undefined }, admin);
    const resumed = await resume(target, admin);
    expect(paused).toEqual({
      ok: true,
      value: { project: 'acme', mount: 'linear', feeds: [{ name: 'cards', status: 'paused' }] },
    });
    expect(whilePaused).toEqual({ status: 'paused', position: 'p-1' });
    expect(refused.ok ? undefined : refused.error.code).toBe('error_feed_paused');
    expect(resumed.ok && resumed.value.feeds).toEqual([{ name: 'cards', status: 'active' }]);
    expect(await feedState()).toEqual({ status: 'active', position: 'p-1' });
  });

  test('refuse a project that does not exist or is archived, and a mount with no feeder', async () => {
    const answers = [
      await pause({ projectId: 'nowhere', mountId: 'linear' }, admin),
      await run({ projectId: 'gone', cardId: 'ENG-1', mount: undefined }, admin),
      await pause({ projectId: 'acme', mountId: 'github' }, admin),
      await run({ projectId: 'acme', cardId: 'ENG-1', mount: 'github' }, admin),
    ];
    expect(answers.map((answer) => (answer.ok ? 'ok' : answer.error.code))).toEqual([
      'error_project_not_found',
      'error_project_not_found',
      'error_feed_not_found',
      'error_feed_not_found',
    ]);
  });
});
