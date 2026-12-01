import { sql, type Kysely } from 'kysely';

/**
 * Creates the audit log: who did what to what, and when, one row per change a person or the server's own command line made, kept and never changed.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE audit_log (
      id      uuid NOT NULL DEFAULT uuidv7(),
      at      timestamptz(3) NOT NULL DEFAULT now(),
      actor   uuid NULL,
      action  text NOT NULL,
      target  text NOT NULL,
      detail  jsonb NOT NULL DEFAULT '{}',
      CONSTRAINT audit_log_pkey PRIMARY KEY (id),
      CONSTRAINT audit_log_actor_fkey FOREIGN KEY (actor) REFERENCES members (id) ON DELETE RESTRICT,
      CONSTRAINT audit_log_action_check CHECK (action ~ '^[a-z]+(_[a-z]+)*\\.[a-z]+(_[a-z]+)*$' AND char_length(action) <= 64),
      CONSTRAINT audit_log_target_check CHECK (char_length(target) BETWEEN 1 AND 200),
      CONSTRAINT audit_log_detail_check CHECK (jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 4000)
    );
    CREATE INDEX audit_log_at_index ON audit_log (at DESC, id DESC)`.execute(database);
}

/**
 * Drops the audit log; every entry is lost.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE audit_log`.execute(database);
}
