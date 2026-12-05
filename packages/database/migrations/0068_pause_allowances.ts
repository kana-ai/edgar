import { sql, type Kysely } from 'kysely';

/**
 * Lets an open pause allow several card families at once: each row names one card in its project, whose runs may start while every other card stays paused. The card a pause allowed through its own columns (migration 0064) moves into the list, and those columns are left empty and unused, kept only so a rollback to the release before this one still reads them; a later migration drops them.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE pause_allowances (
      pause_id    uuid NOT NULL,
      project_id  uuid NOT NULL,
      ticket      text NOT NULL,
      created_at  timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT pause_allowances_pkey PRIMARY KEY (pause_id, project_id, ticket),
      CONSTRAINT pause_allowances_pause_fkey FOREIGN KEY (pause_id) REFERENCES pauses (id) ON DELETE CASCADE,
      CONSTRAINT pause_allowances_project_fkey FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE RESTRICT
    );
    GRANT DELETE ON pause_allowances TO edgar_application;
    INSERT INTO pause_allowances (pause_id, project_id, ticket)
      SELECT id, allowed_project_id, allowed_ticket FROM pauses WHERE allowed_project_id IS NOT NULL;
    UPDATE pauses SET allowed_project_id = NULL, allowed_ticket = NULL WHERE allowed_project_id IS NOT NULL`.execute(
    database,
  );
}

/**
 * Puts the first card each pause allowed back into its own columns, the one card the release before this one reads, and drops the list.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    UPDATE pauses SET allowed_project_id = first.project_id, allowed_ticket = first.ticket
      FROM (
        SELECT DISTINCT ON (pause_id) pause_id, project_id, ticket FROM pause_allowances
        ORDER BY pause_id, created_at, project_id, ticket
      ) first
      WHERE pauses.id = first.pause_id;
    DROP TABLE pause_allowances`.execute(database);
}
