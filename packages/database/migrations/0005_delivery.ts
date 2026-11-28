import { sql, type Kysely } from 'kysely';

/**
 * Creates the outbox, delivered once per lane in order.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createOutbox(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE outbox (
      id               uuid NOT NULL DEFAULT uuidv7(),
      subscriber       text NOT NULL,
      run_id           uuid NULL,
      dedupe_key       text NOT NULL,
      payload          jsonb NOT NULL,
      status           text NOT NULL DEFAULT 'pending',
      attempts         smallint NOT NULL DEFAULT 0,
      max_attempts     smallint NOT NULL,
      ready_at         timestamptz(3) NOT NULL DEFAULT now(),
      lease_epoch      integer NOT NULL DEFAULT 0,
      lease_token_hash bytea NULL,
      lease_expires_at timestamptz(3) NULL,
      last_failure     jsonb NULL,
      created_at       timestamptz(3) NOT NULL DEFAULT now(),
      delivered_at     timestamptz(3) NULL,
      CONSTRAINT outbox_pkey PRIMARY KEY (id),
      CONSTRAINT outbox_run_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE RESTRICT,
      CONSTRAINT outbox_dedupe_unique UNIQUE (subscriber, dedupe_key),
      CONSTRAINT outbox_status_check CHECK (status IN ('pending','sending','delivered','dead')),
      CONSTRAINT outbox_sending_token_check CHECK ((status = 'sending') = (lease_token_hash IS NOT NULL)),
      CONSTRAINT outbox_sending_expiry_check CHECK ((status = 'sending') = (lease_expires_at IS NOT NULL)),
      CONSTRAINT outbox_attempts_check CHECK (attempts >= 0 AND attempts <= max_attempts)
    );
    CREATE INDEX outbox_ready_index ON outbox (ready_at, id) WHERE status = 'pending';
    CREATE INDEX outbox_lane_index ON outbox (subscriber, run_id, id) WHERE status IN ('pending','sending');
    REVOKE DELETE ON outbox FROM edgar_application`.execute(database);
}

/**
 * Creates the owed writes, each converging one slot of an outside object.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createOwedWrites(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE owed_writes (
      id                uuid NOT NULL DEFAULT uuidv7(),
      extension         text NOT NULL,
      target            text NOT NULL,
      slot              text NOT NULL,
      desired           jsonb NOT NULL,
      version           integer NOT NULL DEFAULT 1,
      delivered_version integer NOT NULL DEFAULT 0,
      run_id            uuid NULL,
      status            text NOT NULL DEFAULT 'owed',
      attempts          smallint NOT NULL DEFAULT 0,
      possibly_sent     boolean NOT NULL DEFAULT false,
      ready_at          timestamptz(3) NOT NULL DEFAULT now(),
      lease_epoch       integer NOT NULL DEFAULT 0,
      lease_token_hash  bytea NULL,
      lease_expires_at  timestamptz(3) NULL,
      last_failure      jsonb NULL,
      updated_at        timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT owed_writes_pkey PRIMARY KEY (id),
      CONSTRAINT owed_writes_run_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE RESTRICT,
      CONSTRAINT owed_writes_slot_unique UNIQUE (extension, target, slot),
      CONSTRAINT owed_writes_status_check CHECK (status IN ('owed','sending','settled','failed')),
      CONSTRAINT owed_writes_version_check CHECK (delivered_version >= 0 AND delivered_version <= version),
      CONSTRAINT owed_writes_sending_token_check CHECK ((status = 'sending') = (lease_token_hash IS NOT NULL)),
      CONSTRAINT owed_writes_sending_expiry_check CHECK ((status = 'sending') = (lease_expires_at IS NOT NULL))
    );
    CREATE INDEX owed_writes_ready_index ON owed_writes (ready_at, id) WHERE status = 'owed';
    REVOKE DELETE ON owed_writes FROM edgar_application`.execute(database);
}

/**
 * Creates the delivery tables.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await createOutbox(database);
  await createOwedWrites(database);
}

/**
 * Drops the delivery tables.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE owed_writes;
    DROP TABLE outbox`.execute(database);
}
