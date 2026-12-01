import { sql, type Kysely } from 'kysely';

/** What a run stopped by its money cap says, without the cap: only a workspace Admin sees what runs cost. */
const spent = 'The run has spent its budget.';

/**
 * Rewrites the stored text of every run and step stopped by its money cap, which named the cap, to the text that names no figure.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  for (const table of ['runs', 'steps'])
    await sql`UPDATE ${sql.table(table)} SET failure = jsonb_set(failure, '{message}', to_jsonb(${spent}::text)) WHERE failure->>'code' = 'error_run_budget_spent'`.execute(
      database,
    );
}

/**
 * Keeps the rewritten text: the figure it named is not kept anywhere to put back.
 * @returns Nothing.
 */
export async function down(): Promise<void> {
  await Promise.resolve();
}
