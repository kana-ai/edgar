import type { Generated } from 'kysely';

/** The `chat_threads` table: a person's conversation with Edgar in the web app, about the workspace when `run_id` is null, else about that run. */
export interface ChatThreadsTable {
  readonly id: Generated<string>;
  readonly member_id: string;
  readonly run_id: string | null;
  readonly created_at: Generated<Date>;
  readonly updated_at: Generated<Date>;
}

/** The `chat_messages` table: what a person asked in a thread, in which project, and the run that answers it; the id is the one the sender chose. */
export interface ChatMessagesTable {
  readonly id: string;
  readonly thread_id: string;
  readonly member_id: string;
  readonly project_id: string;
  readonly body: string;
  readonly answer_run_id: string | null;
  readonly created_at: Generated<Date>;
}

/** The tables of migration 0016. */
export interface ChatTables {
  readonly chat_threads: ChatThreadsTable;
  readonly chat_messages: ChatMessagesTable;
}
