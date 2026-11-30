import { sql, type Kysely } from 'kysely';

/**
 * Adds each mount's own key-value state, which a write replaces only when it names the version it read, so two writers never lose each other's change.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE extension_state (
      mount_id    text NOT NULL,
      key         text NOT NULL,
      value       jsonb NOT NULL,
      version     integer NOT NULL,
      updated_at  timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT extension_state_pkey PRIMARY KEY (mount_id, key),
      CONSTRAINT extension_state_mount_check CHECK (length(mount_id) BETWEEN 1 AND 63),
      CONSTRAINT extension_state_key_check CHECK (length(key) BETWEEN 1 AND 200),
      CONSTRAINT extension_state_version_check CHECK (version >= 1),
      CONSTRAINT extension_state_size_check CHECK (octet_length(value::text) <= 2097152)
    )`.execute(database);
}

/**
 * Drops the mounts' state.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE extension_state`.execute(database);
}
