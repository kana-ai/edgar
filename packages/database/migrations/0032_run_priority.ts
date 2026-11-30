import { sql, type Kysely } from 'kysely';

/**
 * Gives each run a priority, 0 urgent to 3 low, with every run stored before it normal (2), rebuilds the claim index so a project's next run is read in claim order: resumed runs first, then by priority, then oldest ready; and indexes the held runs, so a claim under a stage cap counts them without reading every run.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE runs
      ADD COLUMN priority smallint NOT NULL DEFAULT 2,
      ADD CONSTRAINT runs_priority_check CHECK (priority BETWEEN 0 AND 3);
    DROP INDEX runs_claim_index;
    CREATE INDEX runs_claim_index ON runs (project_id, (epoch > 0) DESC, priority, ready_at, id) WHERE status = 'pending';
    CREATE INDEX runs_held_index ON runs (workflow) WHERE status IN ('claimed', 'running')`.execute(
    database,
  );
}

/**
 * Drops the priority of runs and the held index, and puts back the claim index without priority.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP INDEX runs_held_index;
    DROP INDEX runs_claim_index;
    ALTER TABLE runs DROP COLUMN priority;
    CREATE INDEX runs_claim_index ON runs (project_id, (epoch > 0) DESC, ready_at, id) WHERE status = 'pending'`.execute(
    database,
  );
}
