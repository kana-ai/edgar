import { ok, type Result } from '@edgar/core';
import type { QueryResult, RawBuilder } from 'kysely';
import type { DatabaseFailure } from '../postgres/failure';
import type { Database, DatabaseTransaction } from '../postgres/pool';
import { transaction } from '../transaction/execute';
import { ownerPoolOf } from './fresh';

/** Who runs the statement: the schema owner, or the application role every other query of a test database runs as. */
export type StatementRole = 'owner' | 'application';

/**
 * Runs one statement in its own transaction, as the owner or as the application role.
 * @param database The fresh test database.
 * @param statement The statement.
 * @param role Who runs it.
 * @returns The statement's result, or the classified failure; an unmapped failure throws.
 */
export async function runStatement(
  database: Database,
  statement: RawBuilder<unknown>,
  role: StatementRole = 'owner',
): Promise<Result<QueryResult<unknown>, DatabaseFailure>> {
  return transaction(role === 'owner' ? ownerPoolOf(database) : database, async (open) =>
    ok(await statement.execute(open)),
  );
}

/**
 * Runs test setup that only the owner may run, such as deleting rows, ending a session or reading other sessions, in one transaction on the owner's pool of a fresh database.
 * @param database The fresh test database.
 * @param work The setup, given the owner's transaction.
 * @returns What the setup returned; a failure throws, which fails the test.
 */
export async function asOwner<T>(
  database: Database,
  work: (open: DatabaseTransaction) => Promise<T>,
): Promise<T> {
  return ownerPoolOf(database).transaction().execute(work);
}
