import { sql, type Kysely } from 'kysely';

/**
 * Adds OAuth sign-in for MCP clients: oauth_clients, the apps that registered themselves with their name and return addresses; oauth_codes, each code a member allowed, by its SHA-256, deleted when it is exchanged; and on access_tokens the app of a connection, the SHA-256 of its refresh token and when its access token expires, so a connection is one row that its owner sees and revokes like a personal token. The application role may replace a connection's two hashes and its expiry, which is how a refresh rotates them, and may delete codes.
 * shortcut: an app registers with no sign-in and its row is never deleted; delete apps that hold no connection if the table ever grows large.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE oauth_clients (
      id            uuid NOT NULL DEFAULT uuidv7(),
      name          text NOT NULL,
      redirect_uris text[] NOT NULL,
      created_at    timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT oauth_clients_pkey PRIMARY KEY (id),
      CONSTRAINT oauth_clients_name_check CHECK (char_length(name) BETWEEN 1 AND 60),
      CONSTRAINT oauth_clients_redirect_uris_check CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10)
    );
    REVOKE UPDATE ON oauth_clients FROM edgar_application;
    CREATE TABLE oauth_codes (
      hash         bytea NOT NULL,
      client_id    uuid NOT NULL,
      member_id    uuid NOT NULL,
      redirect_uri text NOT NULL,
      challenge    text NOT NULL,
      access       text NOT NULL,
      expires_at   timestamptz(3) NOT NULL,
      CONSTRAINT oauth_codes_pkey PRIMARY KEY (hash),
      CONSTRAINT oauth_codes_client_fkey FOREIGN KEY (client_id) REFERENCES oauth_clients (id) ON DELETE RESTRICT,
      CONSTRAINT oauth_codes_member_fkey FOREIGN KEY (member_id) REFERENCES members (id) ON DELETE RESTRICT,
      CONSTRAINT oauth_codes_access_check CHECK (access IN ('read','write'))
    );
    CREATE INDEX oauth_codes_expires_index ON oauth_codes (expires_at);
    REVOKE UPDATE ON oauth_codes FROM edgar_application;
    GRANT DELETE ON oauth_codes TO edgar_application;
    ALTER TABLE access_tokens
      ADD COLUMN client_id uuid NULL,
      ADD COLUMN refresh_hash bytea NULL,
      ADD COLUMN expires_at timestamptz(3) NULL,
      ADD CONSTRAINT access_tokens_client_fkey FOREIGN KEY (client_id) REFERENCES oauth_clients (id) ON DELETE RESTRICT,
      ADD CONSTRAINT access_tokens_refresh_hash_key UNIQUE (refresh_hash),
      ADD CONSTRAINT access_tokens_connection_check CHECK (
        (client_id IS NULL) = (refresh_hash IS NULL) AND (client_id IS NULL) = (expires_at IS NULL)
      );
    GRANT UPDATE (hash, refresh_hash, expires_at) ON access_tokens TO edgar_application`.execute(
    database,
  );
}

/**
 * Drops OAuth sign-in: every connection an app made is deleted with its tokens, and personal tokens stay.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DELETE FROM access_tokens WHERE client_id IS NOT NULL;
    REVOKE UPDATE (hash, refresh_hash, expires_at) ON access_tokens FROM edgar_application;
    ALTER TABLE access_tokens
      DROP COLUMN client_id,
      DROP COLUMN refresh_hash,
      DROP COLUMN expires_at;
    DROP TABLE oauth_codes;
    DROP TABLE oauth_clients`.execute(database);
}
