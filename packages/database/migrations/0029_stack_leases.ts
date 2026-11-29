import { sql, type Kysely } from 'kysely';

/**
 * Creates stack_leases: which slot of its project's stack pool each run holds, so a worker that restarts finds the run's slot again and no slot is leased twice; a run's lease goes with the run.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE stack_leases (
      project   text NOT NULL,
      slot      integer NOT NULL,
      run_id    uuid NOT NULL,
      leased_at timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT stack_leases_pkey PRIMARY KEY (project, slot),
      CONSTRAINT stack_leases_run_id_key UNIQUE (run_id),
      CONSTRAINT stack_leases_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE,
      CONSTRAINT stack_leases_project_check CHECK (project ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
      CONSTRAINT stack_leases_slot_check CHECK (slot BETWEEN 1 AND 999)
    );
    REVOKE UPDATE ON stack_leases FROM edgar_application;
    GRANT DELETE ON stack_leases TO edgar_application`.execute(database);
}

/**
 * Drops stack_leases; no run holds a stack slot any more.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE stack_leases`.execute(database);
}
