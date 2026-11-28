import { sql, type Kysely } from 'kysely';

/**
 * Creates the agents table: permanent agents synced from AGENT.md files and dynamic agents a run created.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createAgents(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE agents (
      id                uuid NOT NULL DEFAULT uuidv7(),
      project_id        uuid NULL,
      name              text NOT NULL,
      kind              text NOT NULL,
      definition_path   text NULL,
      definition        jsonb NOT NULL,
      definition_sha256 bytea NOT NULL,
      created_by_run    uuid NULL,
      status            text NOT NULL DEFAULT 'active',
      created_at        timestamptz(3) NOT NULL DEFAULT now(),
      retired_at        timestamptz(3) NULL,
      CONSTRAINT agents_pkey PRIMARY KEY (id),
      CONSTRAINT agents_project_fkey FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE RESTRICT,
      CONSTRAINT agents_run_fkey FOREIGN KEY (created_by_run) REFERENCES runs (id) ON DELETE RESTRICT,
      CONSTRAINT agents_name_check CHECK (name ~ '^[a-z][a-z0-9-]{0,39}$'),
      CONSTRAINT agents_kind_check CHECK (kind IN ('permanent','dynamic')),
      CONSTRAINT agents_status_check CHECK (status IN ('active','retired')),
      CONSTRAINT agents_retired_check CHECK ((status = 'retired') = (retired_at IS NOT NULL)),
      CONSTRAINT agents_origin_check CHECK ((kind = 'dynamic') = (created_by_run IS NOT NULL)),
      CONSTRAINT agents_path_check CHECK ((kind = 'permanent') = (definition_path IS NOT NULL)),
      CONSTRAINT agents_definition_check CHECK (jsonb_typeof(definition) = 'object'),
      CONSTRAINT agents_sha256_check CHECK (octet_length(definition_sha256) = 32)
    );
    CREATE UNIQUE INDEX agents_active_name_unique ON agents (project_id, name) NULLS NOT DISTINCT
      WHERE status = 'active';
    CREATE INDEX agents_run_index ON agents (created_by_run) WHERE created_by_run IS NOT NULL;
    REVOKE DELETE ON agents FROM edgar_application`.execute(database);
}

/**
 * Creates the memory scopes: one row per project or agent scope, locked and compared by revision on each capture.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createMemoryScopes(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE memory_scopes (
      id         uuid NOT NULL DEFAULT uuidv7(),
      project_id uuid NOT NULL,
      agent_id   uuid NULL,
      revision   bigint NOT NULL DEFAULT 0,
      entries    integer NOT NULL DEFAULT 0,
      bytes      bigint NOT NULL DEFAULT 0,
      CONSTRAINT memory_scopes_pkey PRIMARY KEY (id),
      CONSTRAINT memory_scopes_project_fkey FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE RESTRICT,
      CONSTRAINT memory_scopes_agent_fkey FOREIGN KEY (agent_id) REFERENCES agents (id) ON DELETE RESTRICT,
      CONSTRAINT memory_scopes_revision_check CHECK (revision >= 0),
      CONSTRAINT memory_scopes_entries_check CHECK (entries BETWEEN 0 AND 5000),
      CONSTRAINT memory_scopes_bytes_check CHECK (bytes BETWEEN 0 AND 20000000)
    );
    CREATE UNIQUE INDEX memory_scopes_key_unique ON memory_scopes (project_id, agent_id) NULLS NOT DISTINCT;
    CREATE INDEX memory_scopes_agent_index ON memory_scopes (agent_id) WHERE agent_id IS NOT NULL;
    REVOKE DELETE ON memory_scopes FROM edgar_application`.execute(database);
}

/**
 * Creates the memories table and its unique content index.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createMemories(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE memories (
      id              uuid NOT NULL DEFAULT uuidv7(),
      project_id      uuid NOT NULL,
      agent_id        uuid NULL,
      kind            text NOT NULL,
      status          text NOT NULL,
      title           text NOT NULL,
      body            text NOT NULL,
      tags            text[] NOT NULL DEFAULT '{}',
      content_sha256  bytea NOT NULL,
      importance      smallint NOT NULL DEFAULT 0,
      embedding       vector NULL,
      embedding_model text NULL,
      actor           jsonb NOT NULL,
      source_run_id   uuid NULL,
      created_at      timestamptz(3) NOT NULL DEFAULT now(),
      updated_at      timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT memories_pkey PRIMARY KEY (id),
      CONSTRAINT memories_project_fkey FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE RESTRICT,
      CONSTRAINT memories_agent_fkey FOREIGN KEY (agent_id) REFERENCES agents (id) ON DELETE RESTRICT,
      CONSTRAINT memories_run_fkey FOREIGN KEY (source_run_id) REFERENCES runs (id) ON DELETE RESTRICT,
      CONSTRAINT memories_kind_check CHECK (kind IN ('fact','decision','lesson','turn','code')),
      CONSTRAINT memories_status_check CHECK (status IN ('proposed','active','retired')),
      CONSTRAINT memories_title_check CHECK (char_length(title) BETWEEN 1 AND 200),
      CONSTRAINT memories_body_check CHECK (octet_length(body) <= 65536),
      CONSTRAINT memories_tags_check CHECK (cardinality(tags) <= 20),
      CONSTRAINT memories_sha256_check CHECK (octet_length(content_sha256) = 32),
      CONSTRAINT memories_importance_check CHECK (importance BETWEEN 0 AND 100),
      CONSTRAINT memories_embedding_check CHECK ((embedding IS NULL) = (embedding_model IS NULL)),
      CONSTRAINT memories_actor_check CHECK (jsonb_typeof(actor) = 'object')
    );
    CREATE UNIQUE INDEX memories_content_unique ON memories (project_id, agent_id, content_sha256)
      NULLS NOT DISTINCT;
    CREATE INDEX memories_agent_index ON memories (agent_id) WHERE agent_id IS NOT NULL;
    CREATE INDEX memories_run_index ON memories (source_run_id) WHERE source_run_id IS NOT NULL;
    REVOKE DELETE ON memories FROM edgar_application`.execute(database);
}

/**
 * Creates the one ParadeDB index of memories; every filter and sort column is inside it, the vector stays outside.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createSearchIndex(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE INDEX memories_search_index ON memories USING bm25 (
      id, title, body, tags, project_id, agent_id,
      (kind::pdb.literal), (status::pdb.literal), importance, created_at
    )`.execute(database);
}

/**
 * Creates the agent and memory tables.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await createAgents(database);
  await createMemoryScopes(database);
  await createMemories(database);
  await createSearchIndex(database);
}

/**
 * Drops the agent and memory tables in dependency order.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE memories;
    DROP TABLE memory_scopes;
    DROP TABLE agents`.execute(database);
}
