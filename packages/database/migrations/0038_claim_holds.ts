import { sql, type Kysely } from 'kysely';

/**
 * Creates claim holds: each time an Admin held claims for a deploy, why if they said, and who released it when, with no member for the server's own command line; at most one is open at a time. While one is open, no worker claims any run, and runs already claimed or running carry on to their next stop.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE claim_holds (
      id          uuid NOT NULL DEFAULT uuidv7(),
      held_by     uuid NULL,
      reason      text NULL,
      held_at     timestamptz(3) NOT NULL DEFAULT now(),
      released_by uuid NULL,
      released_at timestamptz(3) NULL,
      CONSTRAINT claim_holds_pkey PRIMARY KEY (id),
      CONSTRAINT claim_holds_held_by_fkey FOREIGN KEY (held_by) REFERENCES members (id) ON DELETE RESTRICT,
      CONSTRAINT claim_holds_released_by_fkey FOREIGN KEY (released_by) REFERENCES members (id) ON DELETE RESTRICT,
      CONSTRAINT claim_holds_reason_check CHECK (reason IS NULL OR char_length(reason) BETWEEN 1 AND 500),
      CONSTRAINT claim_holds_released_check CHECK (released_at IS NOT NULL OR released_by IS NULL)
    );
    CREATE UNIQUE INDEX claim_holds_open_key ON claim_holds ((true)) WHERE released_at IS NULL;
    REVOKE UPDATE ON claim_holds FROM edgar_application;
    GRANT UPDATE (released_by, released_at) ON claim_holds TO edgar_application`.execute(database);
}

/**
 * Drops claim holds; claims are never held again.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE claim_holds`.execute(database);
}
