import { sql, type Kysely } from 'kysely';

/**
 * Creates questions: what a run asked a person before it waits, with the options its wait accepts, so a reader shows the open question of the step the run waits at; a purged run takes its questions with it.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE questions (
      id             uuid NOT NULL DEFAULT uuidv7(),
      run_id         uuid NOT NULL,
      wait_step      text NOT NULL,
      prompt         text NOT NULL,
      options        jsonb NOT NULL,
      recommendation text NULL,
      asked_at       timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT questions_pkey PRIMARY KEY (id),
      CONSTRAINT questions_run_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE,
      CONSTRAINT questions_wait_step_check CHECK (char_length(wait_step) BETWEEN 1 AND 100),
      CONSTRAINT questions_prompt_check CHECK (char_length(prompt) BETWEEN 1 AND 2000),
      CONSTRAINT questions_options_check CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) <= 5),
      CONSTRAINT questions_recommendation_check CHECK (recommendation IS NULL OR char_length(recommendation) BETWEEN 1 AND 40)
    );
    CREATE INDEX questions_wait_index ON questions (run_id, wait_step, asked_at DESC);
    REVOKE UPDATE ON questions FROM edgar_application`.execute(database);
}

/**
 * Drops questions; open questions are lost, and the runs that asked them keep waiting.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE questions`.execute(database);
}
