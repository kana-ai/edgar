import {
  err,
  fromPromise,
  ok,
  problem,
  type MemberId,
  type Problem,
  type Result,
} from '@edgar/core';
import { mapDatabaseFailure, type Database, type DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { errors } from '../error';
import { holdLock } from './claim';

/** The open claim hold: who held claims, when, and why if they said. */
export interface HoldRecord {
  readonly by: string;
  readonly since: Date;
  readonly reason: string | null;
}

/** Whether claims are held, and how many runs are still claimed or running. */
export interface HoldState {
  readonly open: HoldRecord | undefined;
  readonly active: number;
}

/** The name shown for a hold made through the server's own command line, which no member signs. */
const serverName = 'the server';

/** How long a hold waits for the claim passes under way before it gives up: past the pool's lock wait, inside its statement timeout. */
const holdWait = '4s';

/**
 * Takes the hold lock alone, waiting at most {@link holdWait} for the claim passes that hold it shared.
 * @param open The action's transaction.
 * @returns Nothing once held, error_claims_busy when the passes under way did not end in time, or the database failure.
 */
async function takeHoldLock(open: DatabaseTransaction): Promise<Result<void, Problem>> {
  await sql`SET LOCAL lock_timeout = ${sql.lit(holdWait)}`.execute(open);
  const locked = await fromPromise(
    () => sql`SELECT pg_advisory_xact_lock(${holdLock})`.execute(open),
    (thrown) => thrown,
  );
  if (locked.ok) return ok(undefined);
  const failure = mapDatabaseFailure(locked.error, 'statement');
  if (failure === undefined)
    throw new Error('the hold lock failed with a value the driver did not throw', {
      cause: locked.error,
    });
  return err(
    failure.code === 'error_database_lock_timeout' ? problem(errors, 'error_claims_busy') : failure,
  );
}

/**
 * Holds claims: from now on no worker claims any run, until someone releases the hold. The hold lock waits for every claim pass still open, and makes later passes wait for this one, so once the hold is in, no pass can claim against an older read; status reads take no lock, so they never wait behind a hold.
 * @param open The action's transaction.
 * @param member Who holds, or null for the server's own command line.
 * @param reason Why, in their words, if they said.
 * @returns Nothing, error_claims_held when claims are held already, or error_claims_busy when the claim passes under way did not end in time.
 */
export async function holdClaims(
  open: DatabaseTransaction,
  member: MemberId | null,
  reason: string | null,
): Promise<Result<void, Problem>> {
  const locked = await takeHoldLock(open);
  if (!locked.ok) return locked;
  const inserted = await sql<{ id: string }>`
    INSERT INTO claim_holds (held_by, reason) VALUES (${member}, ${reason})
    ON CONFLICT ((true)) WHERE released_at IS NULL DO NOTHING
    RETURNING id`.execute(open);
  return inserted.rows.length === 0 ? err(problem(errors, 'error_claims_held')) : ok(undefined);
}

/**
 * Releases the claim hold, so workers claim runs again.
 * @param open The action's transaction.
 * @param member Who releases, or null for the server's own command line.
 * @returns Nothing, or error_claims_not_held when claims are not held.
 */
export async function releaseClaims(
  open: DatabaseTransaction,
  member: MemberId | null,
): Promise<Result<void, Problem>> {
  const closed = await open
    .updateTable('claim_holds')
    .set({ released_by: member, released_at: new Date() })
    .where('released_at', 'is', null)
    .returning('id')
    .execute();
  return closed.length === 0 ? err(problem(errors, 'error_claims_not_held')) : ok(undefined);
}

/**
 * Reads the open claim hold, with the name of who made it, and how many runs are still claimed or running.
 * @param database The database.
 * @returns The state.
 */
export async function holdState(database: Database): Promise<HoldState> {
  const [open, counts] = await Promise.all([
    database
      .selectFrom('claim_holds')
      .leftJoin('members', 'members.id', 'claim_holds.held_by')
      .select([
        sql<string>`coalesce(members.display_name, ${serverName})`.as('by'),
        'claim_holds.held_at as since',
        'claim_holds.reason',
      ])
      .where('claim_holds.released_at', 'is', null)
      .executeTakeFirst(),
    database
      .selectFrom('runs')
      .select(sql<number>`count(*)::int`.as('active'))
      .where('status', 'in', ['claimed', 'running'])
      .executeTakeFirstOrThrow(),
  ]);
  return { open, active: counts.active };
}
