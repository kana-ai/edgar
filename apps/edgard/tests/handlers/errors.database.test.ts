import { jsonb, migrations, openMigrationDatabase } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { createErrors } from '../../src/handlers/errors';
import { contextOf, seedProject, seedRun } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;
const before = await freshDatabase();
const beforeOwner = openMigrationDatabase(before.url);

afterAll(async () => {
  await beforeOwner.destroy();
  await before.drop();
  await fresh.drop();
});

const admin = await contextOf('ada@example.com', { default_role: 'admin' });
const errors = createErrors({ database });
const acme = await seedProject(database, 'acme');
const billing = await seedProject(database, 'billing');

/**
 * Adds a log feeder to a project.
 * @param project The project.
 * @param extension The log feeder's mount.
 * @param archived Whether it was archived.
 * @returns The feed's id.
 */
async function feedOf(project: string, extension: string, archived = false): Promise<string> {
  const row = await database
    .insertInto('feeds')
    .values({
      project_id: project,
      extension,
      name: archived ? 'retired' : 'incidents',
      settings: jsonb({ workflow: 'card.to-pr', tracker: 'none' }),
      poll_seconds: 60,
      ...(archived ? { archived_at: sql<Date>`now()` } : {}),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

const cloud = await feedOf(acme, 'google-cloud-logging');
const docker = await feedOf(billing, 'docker');
const retired = await feedOf(acme, 'google-cloud-logging', true);
const declined = await seedRun(database, acme, {
  status: 'cancelled',
  failure: { code: 'error_flow_declined', message: 'Nothing to change' },
  finished_at: new Date(),
});
const running = await seedRun(database, acme, { status: 'running', started_at: new Date() });

/** One stored version of an incident: its feed, upstream id and version, when it came in, and what it says of the sighting. */
const sighting = (
  feed: string,
  upstream: string,
  at: string,
  seen: { readonly kind?: string; readonly count?: number; readonly first?: string } = {},
  extra: { readonly run?: string; readonly state?: 'open' | 'closed' } = {},
) => ({
  feed_id: feed,
  upstream_id: upstream,
  upstream_version: at,
  author_id: 'logs',
  trust: 'team' as const,
  title: `${seen.kind ?? 'resolved'} at ${at}`,
  body: `Seen ${seen.count ?? 0} times.`,
  run_id: extra.run ?? null,
  received_at: new Date(at),
  state: extra.state ?? 'open',
  fingerprint: seen.kind ?? null,
  seen_count: seen.count ?? null,
  first_seen_at: seen.first === undefined ? null : new Date(seen.first),
  last_seen_at: seen.kind === undefined ? null : new Date(at),
});

await database
  .insertInto('feed_items')
  .values([
    sighting(
      cloud,
      'k1-1',
      '2026-11-30T09:01:00.000Z',
      { kind: 'k1', count: 2, first: '2026-11-30T09:00:00.000Z' },
      { run: declined },
    ),
    sighting(cloud, 'k1-1', '2026-11-30T09:05:00.000Z', {
      kind: 'k1',
      count: 5,
      first: '2026-11-30T09:00:00.000Z',
    }),
    sighting(
      cloud,
      'k1-2',
      '2026-11-30T11:00:00.000Z',
      { kind: 'k1', count: 3, first: '2026-11-30T10:58:00.000Z' },
      { run: running },
    ),
    sighting(cloud, 'k1-2', '2026-11-30T11:30:00.000Z', {}, { state: 'closed' }),
    sighting(docker, 'k2-1', '2026-11-30T10:00:00.000Z', {
      kind: 'k2',
      count: 1,
      first: '2026-11-30T10:00:00.000Z',
    }),
    sighting(cloud, 'card-1', '2026-11-30T12:00:00.000Z'),
    sighting(retired, 'k3-1', '2026-11-30T12:00:00.000Z', {
      kind: 'k3',
      count: 9,
      first: '2026-11-30T12:00:00.000Z',
    }),
  ])
  .execute();

describe('the errors handler', () => {
  test('groups each kind of error, counts every sighting once, and says what came of its newest incident', async () => {
    const read = await errors({ limit: 10 }, admin);
    if (!read.ok) throw new Error('the errors were refused', { cause: read.error });
    expect(read.value).toMatchObject({
      count: 2,
      sources: ['docker', 'google-cloud-logging'],
      projects: ['acme', 'billing'],
    });
    expect(read.value.errors).toMatchObject([
      {
        source: 'google-cloud-logging',
        project: 'acme',
        title: 'k1 at 2026-11-30T11:00:00.000Z',
        seen: 8,
        incidents: 2,
        firstSeenAt: '2026-11-30T09:00:00.000Z',
        lastSeenAt: '2026-11-30T11:00:00.000Z',
        state: 'closed',
        run: { runId: running, state: 'running', outcome: null },
      },
      {
        source: 'docker',
        project: 'billing',
        seen: 1,
        incidents: 1,
        state: 'open',
        run: null,
      },
    ]);
  });

  test('keeps a page to one log feeder or project, and pages past the first kind', async () => {
    const bySource = await errors({ source: 'docker', limit: 10 }, admin);
    const byProject = await errors({ project: 'acme', limit: 10 }, admin);
    const second = await errors({ limit: 1, offset: 1 }, admin);
    const past = await errors({ limit: 10, offset: 10 }, admin);
    if (!bySource.ok || !byProject.ok || !second.ok || !past.ok)
      throw new Error('a page was refused');
    expect(bySource.value.errors.map((kind) => kind.project)).toEqual(['billing']);
    expect(byProject.value.errors.map((kind) => kind.source)).toEqual(['google-cloud-logging']);
    expect(byProject.value.sources).toEqual(['docker', 'google-cloud-logging']);
    expect([second.value.count, second.value.errors.map((kind) => kind.source)]).toEqual([
      2,
      ['docker'],
    ]);
    expect([past.value.count, past.value.errors]).toEqual([2, []]);
  });

  test('shows nothing of a project the caller may not see', async () => {
    const billingOnly = await contextOf('bo@example.com', {
      default_role: 'none',
      grants: [{ email: 'bo@example.com', role: 'admin', project: 'billing' }],
    });
    const read = await errors({ project: 'acme', limit: 10 }, billingOnly);
    expect(read).toEqual({
      ok: true,
      value: { errors: [], count: 0, sources: ['docker'], projects: ['billing'] },
    });
  });

  test('shows a log incident stored before its sightings were kept, with how many times it was seen', async () => {
    const project = await seedProject(before.database, 'acme');
    const feed = await before.database
      .insertInto('feeds')
      .values({
        project_id: project,
        extension: 'google-cloud-logging',
        name: 'incidents',
        settings: jsonb({ workflow: 'card.to-pr', tracker: 'none' }),
        poll_seconds: 60,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await before.database
      .insertInto('feed_items')
      .values({
        feed_id: feed.id,
        upstream_id: '0f1e2d3c4b5a6978-1764590400',
        upstream_version: '2026-12-01T13:02:08.000Z',
        author_id: 'logs:google-cloud-logging',
        trust: 'team',
        title: 'Cloud Logging · api: Could not handle job',
        body: 'Seen 306 times from 2026-11-29T04:00:20.000Z to 2026-12-01T13:02:08.000Z.',
        received_at: new Date('2026-12-01T13:02:10.000Z'),
      })
      .execute();
    const backfill = migrations['0055_feed_item_sighting_backfill'];
    if (backfill === undefined) throw new Error('0055 is not listed');
    await backfill.up(beforeOwner);
    const read = await createErrors({ database: before.database })({ limit: 10 }, admin);
    expect(read).toMatchObject({
      ok: true,
      value: {
        count: 1,
        errors: [
          {
            source: 'google-cloud-logging',
            project: 'acme',
            title: 'Cloud Logging · api: Could not handle job',
            seen: 306,
            incidents: 1,
            lastSeenAt: '2026-12-01T13:02:08.000Z',
          },
        ],
      },
    });
  });
});
