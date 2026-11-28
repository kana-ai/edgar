import { sql, type Kysely } from 'kysely';

/**
 * Creates credentials: each member's own provider keys and subscription tokens, sealed with EDGAR_SECRET_KEY, retired and never deleted; the application role may change only their state. Creates credential_usage: which stored credential paid for each proxied request, gone with its session.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE credentials (
      id              uuid NOT NULL DEFAULT uuidv7(),
      member_id       uuid NOT NULL,
      provider        text NOT NULL,
      kind            text NOT NULL,
      sealed          bytea NOT NULL,
      lent            boolean NOT NULL DEFAULT false,
      state           text NOT NULL DEFAULT 'active',
      limited_until   timestamptz(3) NULL,
      last_checked_at timestamptz(3) NULL,
      created_at      timestamptz(3) NOT NULL DEFAULT now(),
      updated_at      timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT credentials_pkey PRIMARY KEY (id),
      CONSTRAINT credentials_member_fkey FOREIGN KEY (member_id) REFERENCES members (id) ON DELETE RESTRICT,
      CONSTRAINT credentials_provider_check CHECK (provider IN ('anthropic','openai')),
      CONSTRAINT credentials_kind_check CHECK (kind IN ('subscription','api_key')),
      CONSTRAINT credentials_subscription_check CHECK (kind = 'api_key' OR provider = 'anthropic'),
      CONSTRAINT credentials_sealed_check CHECK (octet_length(sealed) BETWEEN 29 AND 16412),
      CONSTRAINT credentials_state_check CHECK (state IN ('active','limited','broken','retired')),
      CONSTRAINT credentials_limited_check CHECK ((state = 'limited') = (limited_until IS NOT NULL))
    );
    CREATE INDEX credentials_member_index ON credentials (member_id, provider, created_at) WHERE state <> 'retired';
    CREATE INDEX credentials_lent_index ON credentials (provider, created_at) WHERE lent AND state <> 'retired';
    REVOKE UPDATE ON credentials FROM edgar_application;
    GRANT UPDATE (state, limited_until, last_checked_at, updated_at) ON credentials TO edgar_application;
    CREATE TABLE credential_usage (
      session_id    uuid NOT NULL,
      request_key   text NOT NULL,
      credential_id uuid NOT NULL,
      recorded_at   timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT credential_usage_pkey PRIMARY KEY (session_id, request_key),
      CONSTRAINT credential_usage_session_fkey FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE,
      CONSTRAINT credential_usage_credential_fkey FOREIGN KEY (credential_id) REFERENCES credentials (id) ON DELETE RESTRICT,
      CONSTRAINT credential_usage_request_key_check CHECK (request_key ~ '^[!-~]{1,200}$')
    );
    CREATE INDEX credential_usage_credential_index ON credential_usage (credential_id, recorded_at);
    CREATE TRIGGER credential_usage_refuse_change BEFORE UPDATE OR DELETE ON credential_usage
      FOR EACH ROW EXECUTE FUNCTION refuse_change();
    CREATE TRIGGER credential_usage_refuse_truncate BEFORE TRUNCATE ON credential_usage
      FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();
    REVOKE UPDATE, DELETE, TRUNCATE ON credential_usage FROM edgar_application`.execute(database);
}

/**
 * Drops credential_usage and credentials; every stored credential is lost, and runs fall back to the workspace keys.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE credential_usage;
    DROP TABLE credentials`.execute(database);
}
