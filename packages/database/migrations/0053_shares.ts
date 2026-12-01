import { sql, type Kysely } from 'kysely';

/**
 * Adds the texts an extension publishes at a public link: the SHA-256 of its random token, so a copy of the database opens no link, the mount that made it, its title, the text, who shared it, and when it was stopped; a stopped link stays as a row, so nothing is deleted.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE shares (
      token_hash text NOT NULL,
      mount_id   text NOT NULL,
      title      text NULL,
      text       text NOT NULL,
      created_by uuid NULL REFERENCES members (id),
      created_at timestamptz(3) NOT NULL DEFAULT now(),
      revoked_at timestamptz(3) NULL,
      CONSTRAINT shares_pkey PRIMARY KEY (token_hash),
      CONSTRAINT shares_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
      CONSTRAINT shares_mount_check CHECK (length(mount_id) BETWEEN 1 AND 100),
      CONSTRAINT shares_title_check CHECK (title IS NULL OR length(title) BETWEEN 1 AND 300),
      CONSTRAINT shares_text_check CHECK (length(text) BETWEEN 1 AND 400000)
    );
    REVOKE DELETE ON shares FROM edgar_application`.execute(database);
}

/**
 * Drops the shared texts; every public link answers not found.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE shares`.execute(database);
}
