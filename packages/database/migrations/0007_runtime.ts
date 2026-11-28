import { sql, type Kysely } from 'kysely';

/**
 * Creates the dated model prices, append-only: a new price is a new row from its effective time.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createPrices(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE prices (
      id                             uuid NOT NULL DEFAULT uuidv7(),
      model                          text NOT NULL,
      effective_at                   timestamptz(3) NOT NULL,
      input_micro_usd_per_mtok       bigint NOT NULL,
      cache_read_micro_usd_per_mtok  bigint NOT NULL,
      cache_write_micro_usd_per_mtok bigint NOT NULL,
      output_micro_usd_per_mtok      bigint NOT NULL,
      source                         text NOT NULL,
      created_at                     timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT prices_pkey PRIMARY KEY (id),
      CONSTRAINT prices_model_effective_unique UNIQUE (model, effective_at),
      CONSTRAINT prices_model_check CHECK (model ~ '^[a-z0-9][a-z0-9.-]{0,63}$'),
      CONSTRAINT prices_input_check CHECK (input_micro_usd_per_mtok >= 0),
      CONSTRAINT prices_cache_read_check CHECK (cache_read_micro_usd_per_mtok >= 0),
      CONSTRAINT prices_cache_write_check CHECK (cache_write_micro_usd_per_mtok >= 0),
      CONSTRAINT prices_output_check CHECK (output_micro_usd_per_mtok >= 0),
      CONSTRAINT prices_source_check CHECK (source ~ '^https://[^[:space:]]+$')
    );
    CREATE TRIGGER prices_refuse_change BEFORE UPDATE OR DELETE ON prices
      FOR EACH ROW EXECUTE FUNCTION refuse_change();
    CREATE TRIGGER prices_refuse_truncate BEFORE TRUNCATE ON prices
      FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();
    REVOKE UPDATE, DELETE, TRUNCATE ON prices FROM edgar_application`.execute(database);
}

/**
 * Seeds the standard prices of the models an AGENT.md may name, each row citing the page it was read from on 2026-11-28.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function seedPrices(database: Kysely<unknown>): Promise<void> {
  await sql`
    INSERT INTO prices (model, effective_at, input_micro_usd_per_mtok, cache_read_micro_usd_per_mtok,
                        cache_write_micro_usd_per_mtok, output_micro_usd_per_mtok, source)
    VALUES
      ('claude-opus-5-5', '2026-11-28T00:00:00Z', 4000000, 200000, 5000000, 20000000,
       'https://platform.claude.com/docs/en/about-claude/pricing'),
      ('claude-opus-5', '2026-11-28T00:00:00Z', 5000000, 500000, 6250000, 25000000,
       'https://platform.claude.com/docs/en/about-claude/pricing'),
      ('claude-sonnet-5-5', '2026-11-28T00:00:00Z', 2000000, 100000, 2500000, 10000000,
       'https://platform.claude.com/docs/en/about-claude/pricing'),
      ('claude-sonnet-5', '2026-11-28T00:00:00Z', 2000000, 200000, 2500000, 10000000,
       'https://platform.claude.com/docs/en/about-claude/pricing'),
      ('gpt-5.5', '2026-11-28T00:00:00Z', 5000000, 500000, 5000000, 30000000,
       'https://developers.openai.com/api/docs/pricing'),
      ('gpt-5.3-codex', '2026-11-28T00:00:00Z', 1750000, 175000, 1750000, 14000000,
       'https://developers.openai.com/api/docs/pricing')`.execute(database);
}

/**
 * Creates the sessions: one row per runtime session of an agent step, with the hashes it pinned.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createSessions(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE sessions (
      id                uuid NOT NULL DEFAULT uuidv7(),
      run_id            uuid NOT NULL,
      step_id           uuid NOT NULL,
      parent_session_id uuid NULL,
      agent_id          uuid NULL,
      runtime           text NOT NULL,
      model             text NOT NULL,
      provider_session  text NULL,
      prefix_sha256     bytea NOT NULL,
      definition_sha256 bytea NOT NULL,
      cap_micro_usd     bigint NULL,
      status            text NOT NULL DEFAULT 'open',
      outcome           text NULL,
      transcript_id     uuid NULL,
      opened_at         timestamptz(3) NOT NULL DEFAULT now(),
      closed_at         timestamptz(3) NULL,
      CONSTRAINT sessions_pkey PRIMARY KEY (id),
      CONSTRAINT sessions_run_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE RESTRICT,
      CONSTRAINT sessions_step_fkey FOREIGN KEY (step_id) REFERENCES steps (id) ON DELETE RESTRICT,
      CONSTRAINT sessions_parent_fkey FOREIGN KEY (parent_session_id) REFERENCES sessions (id) ON DELETE RESTRICT,
      CONSTRAINT sessions_agent_fkey FOREIGN KEY (agent_id) REFERENCES agents (id) ON DELETE RESTRICT,
      CONSTRAINT sessions_transcript_fkey FOREIGN KEY (transcript_id) REFERENCES artifacts (id) ON DELETE RESTRICT,
      CONSTRAINT sessions_parent_check CHECK (parent_session_id <> id),
      CONSTRAINT sessions_runtime_check CHECK (runtime IN ('claude-code','claude-sdk','codex','edgar')),
      CONSTRAINT sessions_model_check CHECK (model ~ '^[a-z0-9][a-z0-9.-]{0,63}$'),
      CONSTRAINT sessions_provider_session_check CHECK (char_length(provider_session) BETWEEN 1 AND 200),
      CONSTRAINT sessions_prefix_check CHECK (octet_length(prefix_sha256) = 32),
      CONSTRAINT sessions_definition_check CHECK (octet_length(definition_sha256) = 32),
      CONSTRAINT sessions_cap_check CHECK (cap_micro_usd > 0),
      CONSTRAINT sessions_status_check CHECK (status IN ('open','closed','lost')),
      CONSTRAINT sessions_outcome_check CHECK (outcome IN
        ('completed','budget_stopped','cancelled','deadline','failed','output_incomplete','lost')),
      CONSTRAINT sessions_closed_check CHECK ((status = 'open') = (closed_at IS NULL))
    );
    CREATE INDEX sessions_run_index ON sessions (run_id);
    CREATE INDEX sessions_step_index ON sessions (step_id);
    CREATE INDEX sessions_parent_index ON sessions (parent_session_id) WHERE parent_session_id IS NOT NULL;
    CREATE INDEX sessions_agent_index ON sessions (agent_id) WHERE agent_id IS NOT NULL;
    REVOKE DELETE ON sessions FROM edgar_application`.execute(database);
}

/**
 * Creates the append-only session transcript, one redacted runtime event per row.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createSessionEvents(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE session_events (
      session_id uuid NOT NULL,
      n          integer NOT NULL,
      type       text NOT NULL,
      data       jsonb NOT NULL,
      at         timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT session_events_pkey PRIMARY KEY (session_id, n),
      CONSTRAINT session_events_session_fkey FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT,
      CONSTRAINT session_events_n_check CHECK (n >= 1),
      CONSTRAINT session_events_type_check CHECK (type IN
        ('model.text','tool.requested','tool.decided','tool.result','usage','turn.ended')),
      CONSTRAINT session_events_data_check CHECK (jsonb_typeof(data) = 'object')
    );
    CREATE TRIGGER session_events_refuse_change BEFORE UPDATE OR DELETE ON session_events
      FOR EACH ROW EXECUTE FUNCTION refuse_change();
    CREATE TRIGGER session_events_refuse_truncate BEFORE TRUNCATE ON session_events
      FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();
    REVOKE UPDATE, DELETE, TRUNCATE ON session_events FROM edgar_application`.execute(database);
}

/**
 * Creates the append-only usage, one row per upstream model request the proxy saw.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createUsage(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE usage (
      session_id         uuid NOT NULL,
      request_key        text NOT NULL,
      run_id             uuid NOT NULL,
      project_id         uuid NOT NULL,
      model              text NOT NULL,
      input_tokens       bigint NOT NULL,
      output_tokens      bigint NOT NULL,
      cache_read_tokens  bigint NOT NULL,
      cache_write_tokens bigint NOT NULL,
      price_id           uuid,
      cost_micro_usd     bigint NOT NULL,
      complete           boolean NOT NULL,
      recorded_at        timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT usage_pkey PRIMARY KEY (session_id, request_key),
      CONSTRAINT usage_session_fkey FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE RESTRICT,
      CONSTRAINT usage_run_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE RESTRICT,
      CONSTRAINT usage_project_fkey FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE RESTRICT,
      CONSTRAINT usage_price_fkey FOREIGN KEY (price_id) REFERENCES prices (id) ON DELETE RESTRICT,
      CONSTRAINT usage_request_key_check CHECK (request_key ~ '^[!-~]{1,200}$'),
      CONSTRAINT usage_model_check CHECK (model ~ '^[a-z0-9][a-z0-9.-]{0,63}$'),
      CONSTRAINT usage_input_check CHECK (input_tokens >= 0),
      CONSTRAINT usage_output_check CHECK (output_tokens >= 0),
      CONSTRAINT usage_cache_read_check CHECK (cache_read_tokens >= 0),
      CONSTRAINT usage_cache_write_check CHECK (cache_write_tokens >= 0),
      CONSTRAINT usage_cost_check CHECK (cost_micro_usd >= 0),
      CONSTRAINT usage_priced_check CHECK (price_id IS NOT NULL OR (NOT complete AND cost_micro_usd = 0))
    );
    CREATE INDEX usage_project_recorded_index ON usage (project_id, recorded_at);
    CREATE INDEX usage_run_index ON usage (run_id);
    CREATE INDEX usage_price_index ON usage (price_id);
    CREATE TRIGGER usage_refuse_change BEFORE UPDATE OR DELETE ON usage
      FOR EACH ROW EXECUTE FUNCTION refuse_change();
    CREATE TRIGGER usage_refuse_truncate BEFORE TRUNCATE ON usage
      FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();
    REVOKE UPDATE, DELETE, TRUNCATE ON usage FROM edgar_application`.execute(database);
}

/**
 * Creates the runtime tables and seeds the prices.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await createPrices(database);
  await seedPrices(database);
  await createSessions(database);
  await createSessionEvents(database);
  await createUsage(database);
}

/**
 * Drops the runtime tables in dependency order.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE usage;
    DROP TABLE session_events;
    DROP TABLE sessions;
    DROP TABLE prices`.execute(database);
}
