import { sql, type Kysely } from 'kysely';

/**
 * Creates card_requests: each time an Admin asked for a run of one card of a feed, by its id or link, and what came of it, the run it started or found, or why none started; at most one is open per card and feed, and a worker serves it under a lease.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE card_requests (
      id           uuid NOT NULL DEFAULT uuidv7(),
      feed_id      uuid NOT NULL,
      reference    text NOT NULL,
      requested_by uuid NULL,
      requested_at timestamptz(3) NOT NULL DEFAULT now(),
      due_at       timestamptz(3) NOT NULL DEFAULT now(),
      run_id       uuid NULL,
      started      boolean NULL,
      failure      jsonb NULL,
      settled_at   timestamptz(3) NULL,
      CONSTRAINT card_requests_pkey PRIMARY KEY (id),
      CONSTRAINT card_requests_feed_id_fkey FOREIGN KEY (feed_id) REFERENCES feeds (id) ON DELETE CASCADE,
      CONSTRAINT card_requests_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES members (id) ON DELETE SET NULL,
      CONSTRAINT card_requests_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE SET NULL,
      CONSTRAINT card_requests_reference_check CHECK (char_length(reference) BETWEEN 1 AND 2048)
    );
    CREATE UNIQUE INDEX card_requests_open_key ON card_requests (feed_id, reference) WHERE settled_at IS NULL;
    CREATE INDEX card_requests_due_index ON card_requests (due_at, id) WHERE settled_at IS NULL;
    REVOKE UPDATE ON card_requests FROM edgar_application;
    GRANT UPDATE (due_at, run_id, started, failure, settled_at) ON card_requests TO edgar_application`.execute(
    database,
  );
}

/**
 * Drops card_requests; no card waits for a run on an Admin's word.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE card_requests`.execute(database);
}
