import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import { createHealth } from '../../src/handlers/health';
import { contextOf, seedProject, seedRun } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(async () => {
  await fresh.drop();
});

const admin = await contextOf('admin@example.com', { default_role: 'admin' });
const acme = await seedProject(database, 'acme');
const dayAgo = sql<Date>`now() - interval '25 hours'`;

/**
 * Inserts a feeder of acme and its cursor.
 * @param extension The mount id.
 * @param name The feeder's name.
 * @param cursor The cursor's failures and last failure.
 * @returns Nothing.
 */
async function seedFeed(
  extension: string,
  name: string,
  cursor: { readonly failures: number; readonly last_failure: ReturnType<typeof jsonb> | null },
): Promise<void> {
  const feed = await database
    .insertInto('feeds')
    .values({ project_id: acme, extension, name, settings: jsonb({}), poll_seconds: 60 })
    .returning('id')
    .executeTakeFirstOrThrow();
  await database
    .insertInto('cursors')
    .values({ feed_id: feed.id, ...cursor })
    .execute();
}

await seedFeed('linear', 'cards', {
  failures: 2,
  last_failure: jsonb({ code: 'error_tracker_rate_limited', at: '2026-11-30T10:00:00.5+00:00' }),
});
await seedFeed('github', 'pulls', { failures: 0, last_failure: null });
await seedFeed('sentry', 'issues', { failures: 1, last_failure: jsonb({ code: null }) });
await database
  .insertInto('outbox')
  .values(
    ['dead', 'dead', 'pending'].map((status, index) => ({
      subscriber: 'slack',
      dedupe_key: `k-${index}`,
      payload: jsonb({}),
      max_attempts: 3,
      status: status === 'dead' ? 'dead' : 'pending',
      ...(index === 1 ? { ready_at: dayAgo } : {}),
    })),
  )
  .execute();
await database
  .insertInto('owed_writes')
  .values(
    ['failed', 'failed', 'owed'].map((status, index) => ({
      extension: 'linear',
      target: 'ENG-1',
      slot: `s-${index}`,
      desired: jsonb({}),
      status: status === 'failed' ? 'failed' : 'owed',
      ...(index === 1 ? { updated_at: dayAgo } : {}),
    })),
  )
  .execute();
await seedRun(database, acme, { status: 'parked', park_reason: 'crashed too often' });
const worker = await database
  .insertInto('workers')
  .values({ release: 'release', pid: 1, slots: 1 })
  .returning('id')
  .executeTakeFirstOrThrow();
for (const expires of [
  sql<Date>`now() - interval '1 minute'`,
  sql<Date>`now() + interval '1 minute'`,
]) {
  const run = await seedRun(database, acme, { status: 'running' });
  await database
    .insertInto('leases')
    .values({
      kind: 'run',
      subject_id: run,
      worker_id: worker.id,
      epoch: 1,
      token_hash: Buffer.alloc(32),
      expires_at: expires,
    })
    .execute();
}

describe('the health counters', () => {
  test('count feeder failures, dead deliveries of the last day, stranded and parked runs, then show an open hold, and no free disk without a runs folder', async () => {
    const counters = await createHealth({ database, runsRoot: import.meta.dir })({}, admin);
    expect(
      counters.ok && { ...counters.value, runsFreeGb: typeof counters.value.runsFreeGb },
    ).toEqual({
      feeders: [
        { project: 'acme', mount: 'github', name: 'pulls', failures: 0, lastFailure: null },
        {
          project: 'acme',
          mount: 'linear',
          name: 'cards',
          failures: 2,
          lastFailure: { code: 'error_tracker_rate_limited', at: '2026-11-30T10:00:00.500Z' },
        },
        {
          project: 'acme',
          mount: 'sentry',
          name: 'issues',
          failures: 1,
          lastFailure: { code: null, at: null },
        },
      ],
      deadMessages: 1,
      failedWrites: 1,
      stranded: 1,
      parked: 1,
      claimsHeld: false,
      runsFreeGb: 'number',
    });
    await database.insertInto('claim_holds').values({ reason: 'deploy' }).execute();
    const held = await createHealth({ database })({}, admin);
    const lost = await createHealth({
      database,
      runsRoot: join(import.meta.dir, 'no-such-folder'),
    })({}, admin);
    expect([held.ok && held.value.claimsHeld, held.ok && held.value.runsFreeGb]).toEqual([
      true,
      null,
    ]);
    expect(lost.ok && lost.value.runsFreeGb).toBeNull();
  });
});
