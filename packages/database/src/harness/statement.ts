import { ok, type Result } from '@edgar/core';
import { sql, type QueryResult, type RawBuilder } from 'kysely';
import type { DatabaseFailure } from '../postgres/failure';
import type { Database } from '../postgres/pool';
import { transaction } from '../transaction/execute';

/** Who runs the statement: the schema owner, or the group role the daemon logs in through. */
export type StatementRole = 'owner' | 'application';

/**
 * Runs one statement in its own transaction, as the owner or as the application role.
 * @param database The test database, connected as the owner.
 * @param statement The statement.
 * @param role Who runs it.
 * @returns The statement's result, or the classified failure; an unmapped failure throws.
 */
export async function runStatement(
  database: Database,
  statement: RawBuilder<unknown>,
  role: StatementRole = 'owner',
): Promise<Result<QueryResult<unknown>, DatabaseFailure>> {
  return transaction(database, async (open) => {
    await sql`SET LOCAL ROLE ${sql.raw(role === 'application' ? 'edgar_application' : 'NONE')}`.execute(
      open,
    );
    return ok(await statement.execute(open));
  });
}
