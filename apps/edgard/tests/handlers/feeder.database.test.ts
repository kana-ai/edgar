import { defineExtension, memberId } from '@edgar/core';
import { jsonb } from '@edgar/database';
import { asOwner, freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { z } from 'zod';
import { feederHandlers } from '../../src/handlers/feeder';
import { createFeedsPause } from '../../src/handlers/feeds';
import { contextOf, seedProject, seedRun } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(async () => {
  await fresh.drop();
});

const ada = await database
  .insertInto('members')
  .values({ identity: 'ada-identity', email: 'ada@example.com', display_name: 'Ada Park' })
  .returning('id')
  .executeTakeFirstOrThrow();
const admin = await contextOf('ada@example.com', { default_role: 'admin' }, memberId.parse(ada.id));
const selfWatch = defineExtension({
  name: 'self-watch',
  version: '0.1.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  logs: ({ failures }) => failures,
});
const quiet = defineExtension({
  name: 'quiet',
  version: '0.1.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
});
const mounts = [selfWatch(undefined, { id: 'edgar-self' }), quiet(undefined, { id: 'quiet' })];
const { feeder, feederItems: items } = feederHandlers({ database, mounts });
const pause = createFeedsPause({ database });
const acme = await seedProject(database, 'acme');
const feed = await database
  .insertInto('feeds')
  .values({
    project_id: acme,
    extension: 'uptimerobot',
    name: 'incidents',
    settings: jsonb({ workflow: 'card.to-pr', tracker: 'none' }),
    poll_seconds: 60,
  })
  .returning('id')
  .executeTakeFirstOrThrow();
await database.insertInto('cursors').values({ feed_id: feed.id, position: 'p-1' }).execute();
const archived = await database
  .insertInto('feeds')
  .values({
    project_id: acme,
    extension: 'uptimerobot',
    name: 'retired',
    settings: jsonb({ workflow: 'card.to-pr', tracker: 'none' }),
    poll_seconds: 60,
    archived_at: sql<Date>`now()`,
  })
  .returning('id')
  .executeTakeFirstOrThrow();
const declined = await seedRun(database, acme, {
  status: 'cancelled',
  failure: { code: 'error_flow_declined', message: 'Nothing to change' },
  finished_at: new Date(),
});
const running = await seedRun(database, acme, { status: 'running', started_at: new Date() });
const item = (upstream: string, minutesAgo: number, run: string | null) => ({
  feed_id: feed.id,
  upstream_id: upstream,
  upstream_version: '1',
  author_id: 'monitor',
  trust: 'team' as const,
  title: `${upstream} is down`,
  body: `The ${upstream} monitor stopped answering.`,
  run_id: run,
  received_at: new Date(Date.now() - minutesAgo * 60_000),
  state: 'open' as const,
});
await database
  .insertInto('feed_items')
  .values([
    item('api', 30, declined),
    item('web', 20, running),
    item('docs', 10, null),
    item('old', 60 * 24 * 8, null),
    { ...item('gone', 5, null), feed_id: archived.id },
  ])
  .execute();

describe('the feeder handlers', () => {
  test('read a feeder with who paused it, when and why, and how its last 7 days went', async () => {
    await pause(
      { projectId: 'acme', mountId: 'uptimerobot', reason: 'Noisy after the deploy' },
      admin,
    );
    const read = await feeder({ mountId: 'uptimerobot' }, admin);
    if (!read.ok) throw new Error('the feeder was refused', { cause: read.error });
    const [project] = read.value.projects;
    expect(read.value.mount).toBe('uptimerobot');
    expect(project).toMatchObject({
      project: 'acme',
      feeds: ['incidents'],
      status: 'paused',
      paused: { by: 'Ada Park', reason: 'Noisy after the deploy' },
      failures: 0,
      lastFailure: null,
      week: { came: 3, started: 2, declined: 1, waiting: 1 },
    });
  });

  test('list the items newest first, a page at a time, with what each run came to', async () => {
    const first = await items({ mountId: 'uptimerobot', limit: 2 }, admin);
    const second = await items({ mountId: 'uptimerobot', limit: 2, offset: 2 }, admin);
    if (!first.ok || !second.ok) throw new Error('a page was refused');
    const shown = [...first.value.items, ...second.value.items];
    expect([first.value.count, second.value.count]).toEqual([4, 4]);
    expect(
      shown.map((entry) => [entry.title, entry.run?.state ?? null, entry.run?.outcome ?? null]),
    ).toEqual([
      ['docs is down', null, null],
      ['web is down', 'running', null],
      ['api is down', 'cancelled', 'declined'],
      ['old is down', null, null],
    ]);
  });

  test('refuse a mount that is not mounted, or that cannot feed', async () => {
    const missing = await feeder({ mountId: 'github' }, admin);
    const quietly = await feeder({ mountId: 'quiet' }, admin);
    const listed = await items({ mountId: 'github', limit: 10 }, admin);
    expect([missing, quietly].map((read) => (read.ok ? undefined : read.error.code))).toEqual([
      'error_feeder_not_found',
      'error_feeder_not_found',
    ]);
    expect(listed).toEqual({ ok: true, value: { items: [], count: 0 } });
  });

  test('answer no projects for a mount that can feed but no project reads from', async () => {
    expect(await feeder({ mountId: 'edgar-self' }, admin)).toEqual({
      ok: true,
      value: { mount: 'edgar-self', projects: [] },
    });
  });

  test("count a part that declined because another part's decline made it unneeded among the declined", async () => {
    const followed = await seedRun(database, acme, {
      status: 'cancelled',
      failure: { code: 'error_flow_followed', message: 'Another part was declined' },
      finished_at: new Date(),
    });
    await database
      .insertInto('feed_items')
      .values(item('blog', 15, followed))
      .execute();
    try {
      const read = await feeder({ mountId: 'uptimerobot' }, admin);
      if (!read.ok) throw new Error('the feeder was refused', { cause: read.error });
      expect(read.value.projects[0]?.week).toEqual({
        came: 4,
        started: 3,
        declined: 2,
        waiting: 1,
      });
    } finally {
      await asOwner(database, (open) =>
        open.deleteFrom('feed_items').where('upstream_id', '=', 'blog').execute(),
      );
    }
  });
});
