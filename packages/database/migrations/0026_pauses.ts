import { sql, type Kysely } from 'kysely';

/**
 * Creates pauses: each time an Admin paused new work, why, and who resumed it when, with no member for the server's own command line; at most one is open at a time. While one is open, no run that never started is claimed, and runs already under way carry on.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE pauses (
      id         uuid NOT NULL DEFAULT uuidv7(),
      paused_by  uuid NULL,
      reason     text NOT NULL,
      paused_at  timestamptz(3) NOT NULL DEFAULT now(),
      resumed_by uuid NULL,
      resumed_at timestamptz(3) NULL,
      CONSTRAINT pauses_pkey PRIMARY KEY (id),
      CONSTRAINT pauses_paused_by_fkey FOREIGN KEY (paused_by) REFERENCES members (id) ON DELETE RESTRICT,
      CONSTRAINT pauses_resumed_by_fkey FOREIGN KEY (resumed_by) REFERENCES members (id) ON DELETE RESTRICT,
      CONSTRAINT pauses_reason_check CHECK (char_length(reason) BETWEEN 1 AND 500),
      CONSTRAINT pauses_resumed_check CHECK (resumed_at IS NOT NULL OR resumed_by IS NULL)
    );
    CREATE UNIQUE INDEX pauses_open_key ON pauses ((true)) WHERE resumed_at IS NULL;
    CREATE INDEX pauses_paused_at_index ON pauses (paused_at DESC, id DESC);
    REVOKE UPDATE ON pauses FROM edgar_application;
    GRANT UPDATE (resumed_by, resumed_at) ON pauses TO edgar_application`.execute(database);
}

/**
 * Drops pauses; new work is never held again.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE pauses`.execute(database);
}
