import { sql, type Kysely } from 'kysely';

/**
 * Adds the personal access tokens a member makes to reach `/mcp` from their own tools: the SHA-256 of each token, so a copy of the database opens nothing, its name, whether it only reads, when it was last used and when it was revoked; a revoked token stays as a row, and the application role may change only those two times.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE access_tokens (
      id           uuid NOT NULL DEFAULT uuidv7(),
      member_id    uuid NOT NULL,
      name         text NOT NULL,
      hash         bytea NOT NULL,
      access       text NOT NULL,
      created_at   timestamptz(3) NOT NULL DEFAULT now(),
      last_used_at timestamptz(3) NULL,
      revoked_at   timestamptz(3) NULL,
      CONSTRAINT access_tokens_pkey PRIMARY KEY (id),
      CONSTRAINT access_tokens_member_fkey FOREIGN KEY (member_id) REFERENCES members (id) ON DELETE RESTRICT,
      CONSTRAINT access_tokens_hash_key UNIQUE (hash),
      CONSTRAINT access_tokens_name_check CHECK (char_length(name) BETWEEN 1 AND 60),
      CONSTRAINT access_tokens_access_check CHECK (access IN ('read','write'))
    );
    CREATE INDEX access_tokens_member_index ON access_tokens (member_id, created_at DESC);
    REVOKE UPDATE ON access_tokens FROM edgar_application;
    GRANT UPDATE (last_used_at, revoked_at) ON access_tokens TO edgar_application`.execute(
    database,
  );
}

/**
 * Drops the access tokens; every tool connected with one is refused from then on.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE access_tokens`.execute(database);
}
