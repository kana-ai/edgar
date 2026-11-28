import { sql, type Kysely } from 'kysely';

/**
 * Creates chat_threads: each person's conversations with Edgar in the web app, one about the workspace and one per run they asked about; a purged run takes its thread with it. Creates chat_messages: what a person asked, in which project, and the card.answer run that answers it, keyed by the id the sender chose so a repeated send is kept once; a purged answer run leaves the message without its answer.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE chat_threads (
      id         uuid NOT NULL DEFAULT uuidv7(),
      member_id  uuid NOT NULL,
      run_id     uuid NULL,
      created_at timestamptz(3) NOT NULL DEFAULT now(),
      updated_at timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT chat_threads_pkey PRIMARY KEY (id),
      CONSTRAINT chat_threads_member_fkey FOREIGN KEY (member_id) REFERENCES members (id) ON DELETE RESTRICT,
      CONSTRAINT chat_threads_run_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE,
      CONSTRAINT chat_threads_member_run_key UNIQUE NULLS NOT DISTINCT (member_id, run_id)
    );
    CREATE INDEX chat_threads_member_index ON chat_threads (member_id, updated_at DESC, id DESC);
    CREATE INDEX chat_threads_run_index ON chat_threads (run_id) WHERE run_id IS NOT NULL;
    REVOKE UPDATE ON chat_threads FROM edgar_application;
    GRANT UPDATE (updated_at) ON chat_threads TO edgar_application;
    CREATE TABLE chat_messages (
      id            uuid NOT NULL,
      thread_id     uuid NOT NULL,
      member_id     uuid NOT NULL,
      project_id    uuid NOT NULL,
      body          text NOT NULL,
      answer_run_id uuid NULL,
      created_at    timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT chat_messages_pkey PRIMARY KEY (id),
      CONSTRAINT chat_messages_thread_fkey FOREIGN KEY (thread_id) REFERENCES chat_threads (id) ON DELETE CASCADE,
      CONSTRAINT chat_messages_member_fkey FOREIGN KEY (member_id) REFERENCES members (id) ON DELETE RESTRICT,
      CONSTRAINT chat_messages_project_fkey FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE RESTRICT,
      CONSTRAINT chat_messages_answer_run_fkey FOREIGN KEY (answer_run_id) REFERENCES runs (id) ON DELETE SET NULL,
      CONSTRAINT chat_messages_body_check CHECK (char_length(body) BETWEEN 1 AND 4000)
    );
    CREATE INDEX chat_messages_thread_index ON chat_messages (thread_id, created_at DESC, id DESC);
    CREATE INDEX chat_messages_answer_run_index ON chat_messages (answer_run_id) WHERE answer_run_id IS NOT NULL;
    REVOKE UPDATE ON chat_messages FROM edgar_application`.execute(database);
}

/**
 * Drops chat_messages and chat_threads; every chat is lost, and the runs that answered them stay.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE chat_messages;
    DROP TABLE chat_threads`.execute(database);
}
