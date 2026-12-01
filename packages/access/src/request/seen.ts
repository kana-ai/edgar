import type { MemberId, Result } from '@edgar/core';
import { read, type Database, type DatabaseFailure } from '@edgar/database';
import { sql } from 'kysely';

/**
 * Records that a member used EDGAR now, at most once every five minutes, so a burst of requests writes once.
 * @param database The typed database.
 * @param member The signed-in member.
 * @returns Nothing, or the database failure, which the caller logs without failing the request.
 */
export async function markSeen(
  database: Database,
  member: MemberId,
): Promise<Result<undefined, DatabaseFailure>> {
  return read(database, async (writer) => {
    await writer
      .updateTable('members')
      .set({ last_seen_at: sql<Date>`now()` })
      .where('id', '=', member)
      .where((row) =>
        row.or([
          row('last_seen_at', 'is', null),
          row('last_seen_at', '<', sql<Date>`now() - interval '5 minutes'`),
        ]),
      )
      .execute();
    return undefined;
  });
}
