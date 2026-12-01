import { sql, type Kysely } from 'kysely';

/**
 * Keeps each member's roles in the database: a workspace role on the member row, unset until it is first written from edgar.toml, and one row per project grant.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE members
      ADD COLUMN role text NULL,
      ADD CONSTRAINT members_role_check CHECK (role IN ('none','viewer','operator','admin'));
    CREATE TABLE member_grants (
      member_id uuid NOT NULL REFERENCES members (id),
      project   text NOT NULL,
      role      text NOT NULL,
      CONSTRAINT member_grants_pkey PRIMARY KEY (member_id, project),
      CONSTRAINT member_grants_project_check CHECK (length(project) BETWEEN 1 AND 63),
      CONSTRAINT member_grants_role_check CHECK (role IN ('none','viewer','operator','admin'))
    )`.execute(database);
}

/**
 * Drops the stored roles; edgar.toml decides every role again.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE member_grants;
    ALTER TABLE members DROP COLUMN role`.execute(database);
}
