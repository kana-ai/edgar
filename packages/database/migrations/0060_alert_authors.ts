import { sql, type Kysely } from 'kysely';

/**
 * Gives stored security alerts the author id every other finding has, so a retry of one is trusted as before. The id starts with `finding:`, which the release before this one already trusts, so both releases read the rows the same way while workers are replaced.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    UPDATE feed_items SET author_id = 'finding:' || author_id
    WHERE author_id LIKE 'dependabot:%'`.execute(database);
  await sql`
    UPDATE runs SET settings = jsonb_set(settings, '{intake,author,id}',
      to_jsonb('finding:' || (settings #>> '{intake,author,id}')))
    WHERE settings #>> '{intake,author,id}' LIKE 'dependabot:%'`.execute(database);
  await sql`
    UPDATE runs SET input = jsonb_set(input, '{item,authorId}',
      to_jsonb('finding:' || (input #>> '{item,authorId}')))
    WHERE input #>> '{item,authorId}' LIKE 'dependabot:%'`.execute(database);
}

/**
 * Leaves the new author ids in place: the release before this one trusts them too.
 * @returns Nothing.
 */
export async function down(): Promise<void> {
  await Promise.resolve();
}
