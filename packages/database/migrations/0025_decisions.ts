import { sql, type Kysely } from 'kysely';

/**
 * Creates decisions: a person's word that closed a finding in its scanner, kept per mount by the finding's stable key once the close was delivered, so a newer record of the same finding is closed again with the same words instead of starting a run; a purged run leaves the decision without its run.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE decisions (
      extension  text NOT NULL,
      finding    text NOT NULL,
      note       text NOT NULL,
      reason     text NOT NULL,
      decided_at timestamptz(3) NOT NULL,
      run_id     uuid NULL,
      updated_at timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT decisions_pkey PRIMARY KEY (extension, finding),
      CONSTRAINT decisions_run_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE SET NULL,
      CONSTRAINT decisions_finding_check CHECK (char_length(finding) BETWEEN 1 AND 500),
      CONSTRAINT decisions_note_check CHECK (char_length(note) BETWEEN 1 AND 2000),
      CONSTRAINT decisions_reason_check CHECK (reason IN ('accepted', 'inaccurate', 'unused'))
    );
    CREATE INDEX decisions_run_index ON decisions (run_id) WHERE run_id IS NOT NULL`.execute(
    database,
  );
}

/**
 * Drops decisions; a newer record of a finding closed upstream starts a run again.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE decisions`.execute(database);
}
