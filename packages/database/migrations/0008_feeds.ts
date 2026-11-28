import { sql, type Kysely } from 'kysely';

/**
 * Creates the feeds, one row per feeder of a project, archived when the feeder leaves the configuration.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createFeeds(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE feeds (
      id           uuid NOT NULL DEFAULT uuidv7(),
      project_id   uuid NOT NULL,
      extension    text NOT NULL,
      name         text NOT NULL,
      settings     jsonb NOT NULL,
      status       text NOT NULL DEFAULT 'active',
      poll_seconds integer NOT NULL,
      created_at   timestamptz(3) NOT NULL DEFAULT now(),
      archived_at  timestamptz(3) NULL,
      CONSTRAINT feeds_pkey PRIMARY KEY (id),
      CONSTRAINT feeds_project_fkey FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE RESTRICT,
      CONSTRAINT feeds_extension_check CHECK (extension ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
      CONSTRAINT feeds_name_check CHECK (name ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
      CONSTRAINT feeds_settings_check CHECK (jsonb_typeof(settings) = 'object'),
      CONSTRAINT feeds_status_check CHECK (status IN ('active','paused')),
      CONSTRAINT feeds_poll_check CHECK (poll_seconds BETWEEN 10 AND 86400),
      CONSTRAINT feeds_archived_check CHECK (archived_at IS NULL OR archived_at >= created_at)
    );
    CREATE UNIQUE INDEX feeds_name_unique ON feeds (project_id, name) WHERE archived_at IS NULL;
    REVOKE DELETE ON feeds FROM edgar_application`.execute(database);
}

/**
 * Creates the cursors, rewritten on every poll under compare-and-swap; a feed that never polled has no position yet.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createCursors(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE cursors (
      feed_id      uuid NOT NULL,
      position     text NULL,
      version      integer NOT NULL DEFAULT 1,
      advanced_at  timestamptz(3) NOT NULL DEFAULT now(),
      due_at       timestamptz(3) NOT NULL DEFAULT now(),
      failures     smallint NOT NULL DEFAULT 0,
      last_failure jsonb NULL,
      CONSTRAINT cursors_pkey PRIMARY KEY (feed_id),
      CONSTRAINT cursors_feed_fkey FOREIGN KEY (feed_id) REFERENCES feeds (id) ON DELETE RESTRICT,
      CONSTRAINT cursors_position_check CHECK (char_length(position) BETWEEN 1 AND 2048),
      CONSTRAINT cursors_version_check CHECK (version >= 1),
      CONSTRAINT cursors_failures_check CHECK (failures >= 0)
    );
    CREATE INDEX cursors_due_index ON cursors (due_at, feed_id);
    REVOKE DELETE ON cursors FROM edgar_application`.execute(database);
}

/**
 * Creates the feed items: each version of an upstream item stored once, with its untrusted text and the run it started.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createFeedItems(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE feed_items (
      id               uuid NOT NULL DEFAULT uuidv7(),
      feed_id          uuid NOT NULL,
      upstream_id      text NOT NULL,
      upstream_version text NOT NULL,
      author_id        text NOT NULL,
      trust            text NOT NULL,
      title            text NOT NULL,
      body             text NOT NULL,
      run_id           uuid NULL,
      received_at      timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT feed_items_pkey PRIMARY KEY (id),
      CONSTRAINT feed_items_feed_fkey FOREIGN KEY (feed_id) REFERENCES feeds (id) ON DELETE RESTRICT,
      CONSTRAINT feed_items_run_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE RESTRICT,
      CONSTRAINT feed_items_upstream_unique UNIQUE (feed_id, upstream_id, upstream_version),
      CONSTRAINT feed_items_upstream_id_check CHECK (char_length(upstream_id) BETWEEN 1 AND 300),
      CONSTRAINT feed_items_upstream_version_check CHECK (char_length(upstream_version) BETWEEN 1 AND 300),
      CONSTRAINT feed_items_author_check CHECK (char_length(author_id) BETWEEN 1 AND 300),
      CONSTRAINT feed_items_trust_check CHECK (trust IN ('team','outside')),
      CONSTRAINT feed_items_title_check CHECK (octet_length(title) <= 4096),
      CONSTRAINT feed_items_body_check CHECK (octet_length(body) <= 65536)
    );
    CREATE INDEX feed_items_run_index ON feed_items (run_id) WHERE run_id IS NOT NULL;
    REVOKE DELETE ON feed_items FROM edgar_application`.execute(database);
}

/**
 * Creates the feed tables.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await createFeeds(database);
  await createCursors(database);
  await createFeedItems(database);
}

/**
 * Drops the feed tables in dependency order.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE feed_items;
    DROP TABLE cursors;
    DROP TABLE feeds`.execute(database);
}
