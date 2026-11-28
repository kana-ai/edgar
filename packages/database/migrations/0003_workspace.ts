import { sql, type Kysely } from 'kysely';

/**
 * Creates the function every append-only table's triggers call.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createRefuseChange(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
    BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '0A000'; END $$`.execute(
    database,
  );
}

/**
 * Creates the projects and members tables, archived and never deleted.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createPeopleAndProjects(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE projects (
      id            uuid NOT NULL DEFAULT uuidv7(),
      slug          text NOT NULL,
      name          text NOT NULL,
      path          text NOT NULL,
      config_digest text NOT NULL,
      created_at    timestamptz(3) NOT NULL DEFAULT now(),
      archived_at   timestamptz(3) NULL,
      CONSTRAINT projects_pkey PRIMARY KEY (id),
      CONSTRAINT projects_slug_check CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
      CONSTRAINT projects_archived_check CHECK (archived_at IS NULL OR archived_at >= created_at)
    );
    CREATE UNIQUE INDEX projects_slug_unique ON projects (slug) WHERE archived_at IS NULL;
    CREATE TABLE members (
      id           uuid NOT NULL DEFAULT uuidv7(),
      identity     text NOT NULL,
      email        text NOT NULL,
      display_name text NOT NULL,
      created_at   timestamptz(3) NOT NULL DEFAULT now(),
      archived_at  timestamptz(3) NULL,
      CONSTRAINT members_pkey PRIMARY KEY (id),
      CONSTRAINT members_email_check CHECK (email = lower(email)),
      CONSTRAINT members_archived_check CHECK (archived_at IS NULL OR archived_at >= created_at)
    );
    CREATE UNIQUE INDEX members_identity_unique ON members (identity) WHERE archived_at IS NULL;
    CREATE UNIQUE INDEX members_email_unique ON members (email) WHERE archived_at IS NULL;
    REVOKE DELETE ON projects, members FROM edgar_application`.execute(database);
}

/**
 * Creates the configuration generations and the append-only settings change record.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createConfiguration(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE config_generations (
      id         uuid NOT NULL DEFAULT uuidv7(),
      hash       text NOT NULL,
      files      jsonb NOT NULL,
      extensions jsonb NOT NULL,
      loaded_at  timestamptz(3) NOT NULL DEFAULT now(),
      loaded_by  text NOT NULL,
      CONSTRAINT config_generations_pkey PRIMARY KEY (id),
      CONSTRAINT config_generations_hash_unique UNIQUE (hash),
      CONSTRAINT config_generations_files_check CHECK (jsonb_typeof(files) = 'object'),
      CONSTRAINT config_generations_extensions_check CHECK (jsonb_typeof(extensions) = 'array'),
      CONSTRAINT config_generations_loaded_by_check CHECK (loaded_by ~ '^(start|cli|settings:[0-9a-f-]{36})$')
    );
    REVOKE DELETE ON config_generations FROM edgar_application;
    CREATE TABLE settings_changes (
      id          uuid NOT NULL DEFAULT uuidv7(),
      member_id   uuid NOT NULL,
      file        text NOT NULL,
      before_hash text NOT NULL,
      after_hash  text NOT NULL,
      diff        text NOT NULL,
      created_at  timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT settings_changes_pkey PRIMARY KEY (id),
      CONSTRAINT settings_changes_member_fkey FOREIGN KEY (member_id) REFERENCES members (id) ON DELETE RESTRICT,
      CONSTRAINT settings_changes_diff_check CHECK (octet_length(diff) <= 65536)
    );
    CREATE INDEX settings_changes_member_index ON settings_changes (member_id);
    CREATE TRIGGER settings_changes_refuse_change BEFORE UPDATE OR DELETE ON settings_changes
      FOR EACH ROW EXECUTE FUNCTION refuse_change();
    CREATE TRIGGER settings_changes_refuse_truncate BEFORE TRUNCATE ON settings_changes
      FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();
    REVOKE UPDATE, DELETE, TRUNCATE ON settings_changes FROM edgar_application`.execute(database);
}

/**
 * Creates the workspace tables.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await createRefuseChange(database);
  await createPeopleAndProjects(database);
  await createConfiguration(database);
}

/**
 * Drops the workspace tables in dependency order.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE settings_changes;
    DROP TABLE config_generations;
    DROP TABLE members;
    DROP TABLE projects;
    DROP FUNCTION refuse_change()`.execute(database);
}
