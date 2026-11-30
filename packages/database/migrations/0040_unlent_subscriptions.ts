import { sql, type Kysely } from 'kysely';

/**
 * Stops showing a stored subscription as lent: a subscription pays only for the runs its owner starts, so its lent flag no longer means anything.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`UPDATE credentials SET lent = false, updated_at = now() WHERE kind = 'subscription' AND lent`.execute(
    database,
  );
}

/**
 * Does nothing: which subscriptions were marked lent is not kept, and none is lent again.
 * @returns Nothing.
 */
export async function down(): Promise<void> {}
