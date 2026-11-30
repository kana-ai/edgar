import type { OutputOf } from '@edgar/contracts';
import { ok } from '@edgar/core';
import { read, type Database } from '@edgar/database';
import { expiredRunLeases } from '@edgar/engine';
import { sql } from 'kysely';
import type { Handler } from '../http/pipeline';
import { freeGigabytes } from '../process/disk';
import type { RunFiles } from './folder';

/** What the health counters read: the database, and the runs folder when the sessions are configured. */
export interface HealthDependencies extends RunFiles {
  readonly database: Database;
}

/** The most feeders the counters list. */
const feederLimit = 200;

/**
 * Reads each feeder of a live project, with its failures in a row and its last failure's code and time.
 * shortcut: the first 200 feeders by project, mount and name; page them when a workspace has more.
 * @param reader The typed database.
 * @returns The feeders, as the wire shows them.
 */
async function feedersOf(reader: Database): Promise<OutputOf<'health'>['feeders']> {
  const rows = await reader
    .selectFrom('feeds')
    .innerJoin('projects', 'projects.id', 'feeds.project_id')
    .innerJoin('cursors', 'cursors.feed_id', 'feeds.id')
    .select([
      'projects.slug as project',
      'feeds.extension as mount',
      'feeds.name',
      'cursors.failures',
      sql<boolean>`cursors.last_failure IS NOT NULL`.as('failed'),
      sql<string | null>`cursors.last_failure->>'code'`.as('code'),
      sql<Date | null>`(cursors.last_failure->>'at')::timestamptz`.as('at'),
    ])
    .where('feeds.archived_at', 'is', null)
    .where('projects.archived_at', 'is', null)
    .orderBy('projects.slug')
    .orderBy('feeds.extension')
    .orderBy('feeds.name')
    .limit(feederLimit)
    .execute();
  return rows.map(({ failed, code, at, ...feeder }) => ({
    ...feeder,
    lastFailure: failed ? { code, at: at?.toISOString() ?? null } : null,
  }));
}

/**
 * Counts what went wrong: messages that died and writes that failed in the last 24 hours, runs whose holder's lease expired, and parked runs.
 * @param reader The typed database.
 * @returns The four counts.
 */
async function countsOf(reader: Database) {
  const count = sql<number>`count(*)::int`.as('n');
  const lastDay = sql<Date>`now() - interval '24 hours'`;
  const [dead, failed, stranded, parked] = await Promise.all([
    reader
      .selectFrom('outbox')
      .select(count)
      .where('status', '=', 'dead')
      .where('ready_at', '>', lastDay)
      .executeTakeFirstOrThrow(),
    reader
      .selectFrom('owed_writes')
      .select(count)
      .where('status', '=', 'failed')
      .where('updated_at', '>', lastDay)
      .executeTakeFirstOrThrow(),
    expiredRunLeases(reader).select(count).executeTakeFirstOrThrow(),
    reader
      .selectFrom('runs')
      .select(count)
      .where('status', '=', 'parked')
      .executeTakeFirstOrThrow(),
  ]);
  return {
    deadMessages: dead.n,
    failedWrites: failed.n,
    stranded: stranded.n,
    parked: parked.n,
  };
}

/**
 * Builds the handler that answers an Admin the counters that show trouble without the logs.
 * @param dependencies The database and the runs folder.
 * @returns The handler.
 */
export function createHealth(dependencies: HealthDependencies): Handler<'health'> {
  return async () => {
    const counted = await read(dependencies.database, (reader) =>
      Promise.all([
        feedersOf(reader),
        countsOf(reader),
        reader
          .selectFrom('claim_holds')
          .select('id')
          .where('released_at', 'is', null)
          .executeTakeFirst(),
      ]),
    );
    if (!counted.ok) return counted;
    const [feeders, counts, hold] = counted.value;
    const free =
      dependencies.runsRoot === undefined ? undefined : freeGigabytes(dependencies.runsRoot);
    return ok({
      feeders,
      ...counts,
      claimsHeld: hold !== undefined,
      runsFreeGb: free === undefined ? null : Math.round(free * 10) / 10,
    });
  };
}
