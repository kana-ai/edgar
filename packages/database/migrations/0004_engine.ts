import { sql, type Kysely } from 'kysely';

/**
 * Creates the runs table.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createRuns(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE runs (
      id                   uuid NOT NULL DEFAULT uuidv7(),
      project_id           uuid NOT NULL,
      workflow             text NOT NULL,
      workflow_fingerprint text NOT NULL,
      release              text NOT NULL,
      trigger_key          text NOT NULL,
      title                text NOT NULL,
      ticket               text NULL,
      requested_by         uuid NULL,
      retry_of             uuid NULL,
      retry_from_stage     smallint NULL,
      status               text NOT NULL DEFAULT 'pending',
      epoch                integer NOT NULL DEFAULT 0,
      event_count          integer NOT NULL DEFAULT 0,
      internal_retries     smallint NOT NULL DEFAULT 0,
      waiting_on           text NULL,
      wait_signal          text NULL,
      wake_at              timestamptz(3) NULL,
      ready_at             timestamptz(3) NOT NULL DEFAULT now(),
      cancel_requested_at  timestamptz(3) NULL,
      budget_micro_usd     bigint NOT NULL,
      spent_micro_usd      bigint NOT NULL DEFAULT 0,
      deadline_at          timestamptz(3) NOT NULL,
      settings             jsonb NOT NULL,
      input                jsonb NOT NULL,
      failure              jsonb NULL,
      park_reason          text NULL,
      created_at           timestamptz(3) NOT NULL DEFAULT now(),
      started_at           timestamptz(3) NULL,
      finished_at          timestamptz(3) NULL,
      updated_at           timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT runs_pkey PRIMARY KEY (id),
      CONSTRAINT runs_project_fkey FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE RESTRICT,
      CONSTRAINT runs_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES members (id) ON DELETE RESTRICT,
      CONSTRAINT runs_retry_of_fkey FOREIGN KEY (retry_of) REFERENCES runs (id) ON DELETE RESTRICT,
      CONSTRAINT runs_trigger_unique UNIQUE (project_id, trigger_key),
      CONSTRAINT runs_status_check CHECK (status IN ('pending','claimed','running','waiting','succeeded','failed','cancelled','parked')),
      CONSTRAINT runs_waiting_on_check CHECK (waiting_on IN ('person','signal','time')),
      CONSTRAINT runs_waiting_check CHECK ((status = 'waiting') = (waiting_on IS NOT NULL)),
      CONSTRAINT runs_wake_check CHECK (waiting_on IS NULL OR wake_at IS NOT NULL),
      CONSTRAINT runs_wait_signal_check CHECK (wait_signal IS NULL OR waiting_on IN ('person','signal')),
      CONSTRAINT runs_parked_check CHECK ((status = 'parked') = (park_reason IS NOT NULL)),
      CONSTRAINT runs_failed_check CHECK (status <> 'failed' OR failure IS NOT NULL),
      CONSTRAINT runs_finished_check CHECK ((status IN ('succeeded','failed','cancelled')) = (finished_at IS NOT NULL)),
      CONSTRAINT runs_money_check CHECK (budget_micro_usd >= 0 AND spent_micro_usd >= 0),
      CONSTRAINT runs_retry_check CHECK ((retry_of IS NULL) = (retry_from_stage IS NULL))
    )`.execute(database);
}

/**
 * Creates the queue, wake, history and retry indexes of runs.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createRunIndexes(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE INDEX runs_claim_index ON runs (project_id, (epoch > 0) DESC, ready_at, id) WHERE status = 'pending';
    CREATE INDEX runs_wake_index ON runs (wake_at) WHERE status = 'waiting';
    CREATE INDEX runs_project_created_index ON runs (project_id, created_at DESC);
    CREATE INDEX runs_ticket_index ON runs (project_id, ticket, created_at DESC) WHERE ticket IS NOT NULL;
    CREATE INDEX runs_retry_of_index ON runs (retry_of) WHERE retry_of IS NOT NULL`.execute(
    database,
  );
}

/**
 * Creates the steps table.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createSteps(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE steps (
      id            uuid NOT NULL DEFAULT uuidv7(),
      run_id        uuid NOT NULL,
      name          text NOT NULL,
      seq           integer NOT NULL,
      stage         smallint NOT NULL,
      kind          text NOT NULL,
      display       text NOT NULL,
      status        text NOT NULL DEFAULT 'pending',
      attempt       smallint NOT NULL DEFAULT 0,
      max_attempts  smallint NOT NULL,
      delivery      text NULL,
      call_key      text NULL,
      possibly_sent boolean NOT NULL DEFAULT false,
      ready_at      timestamptz(3) NOT NULL DEFAULT now(),
      input         jsonb NULL,
      output        jsonb NULL,
      failure       jsonb NULL,
      started_at    timestamptz(3) NULL,
      finished_at   timestamptz(3) NULL,
      created_at    timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT steps_pkey PRIMARY KEY (id),
      CONSTRAINT steps_run_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE RESTRICT,
      CONSTRAINT steps_run_name_unique UNIQUE (run_id, name),
      CONSTRAINT steps_run_seq_unique UNIQUE (run_id, seq),
      CONSTRAINT steps_kind_check CHECK (kind IN ('local','remote','agent','wait')),
      CONSTRAINT steps_display_check CHECK (display IN ('model','tool','commit','hidden')),
      CONSTRAINT steps_status_check CHECK (status IN ('pending','running','waiting','unknown','succeeded','failed','cancelled')),
      CONSTRAINT steps_delivery_check CHECK (delivery IN ('idempotent','lookup')),
      CONSTRAINT steps_remote_delivery_check CHECK ((kind = 'remote') = (delivery IS NOT NULL)),
      CONSTRAINT steps_remote_call_key_check CHECK ((kind = 'remote') = (call_key IS NOT NULL)),
      CONSTRAINT steps_unknown_check CHECK (status <> 'unknown' OR kind IN ('remote','agent')),
      CONSTRAINT steps_sent_check CHECK (NOT possibly_sent OR kind = 'remote'),
      CONSTRAINT steps_attempt_check CHECK (attempt >= 0 AND attempt <= max_attempts),
      CONSTRAINT steps_finished_check CHECK ((status IN ('succeeded','failed','cancelled')) = (finished_at IS NOT NULL))
    )`.execute(database);
}

/**
 * Creates the append-only journal with its refusing triggers and revoked rights.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createStepEvents(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE step_events (
      run_id     uuid NOT NULL,
      n          integer NOT NULL,
      step_id    uuid NULL,
      epoch      integer NOT NULL,
      type       text NOT NULL,
      actor_kind text NOT NULL,
      actor_id   text NOT NULL,
      release    text NOT NULL,
      data       jsonb NOT NULL,
      at         timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT step_events_pkey PRIMARY KEY (run_id, n),
      CONSTRAINT step_events_run_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE RESTRICT,
      CONSTRAINT step_events_step_fkey FOREIGN KEY (step_id) REFERENCES steps (id) ON DELETE RESTRICT,
      CONSTRAINT step_events_actor_check CHECK (actor_kind IN ('engine','worker','member','feeder','agent')),
      CONSTRAINT step_events_type_check CHECK (type IN (
        'run_created','run_claimed','run_started','run_waiting','run_woken','run_requeued','run_parked','run_resumed',
        'run_cancel_requested','run_cancelled','run_succeeded','run_failed',
        'step_started','step_intent','step_unsent','step_succeeded','step_retry','step_failed','step_unknown',
        'step_looked_up','step_cancelled','signal_kept','signal_consumed','budget_stop','delivery_dead'))
    );
    CREATE INDEX step_events_step_index ON step_events (step_id) WHERE step_id IS NOT NULL;
    CREATE TRIGGER step_events_refuse_change BEFORE UPDATE OR DELETE ON step_events
      FOR EACH ROW EXECUTE FUNCTION refuse_change();
    CREATE TRIGGER step_events_refuse_truncate BEFORE TRUNCATE ON step_events
      FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();
    REVOKE UPDATE, DELETE, TRUNCATE ON step_events FROM edgar_application`.execute(database);
}

/**
 * Creates the signals kept for a run until a wait step consumes them.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createSignals(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE signals (
      id          uuid NOT NULL DEFAULT uuidv7(),
      run_id      uuid NOT NULL,
      name        text NOT NULL,
      dedupe_key  text NOT NULL,
      payload     jsonb NOT NULL,
      sent_by     text NOT NULL,
      status      text NOT NULL DEFAULT 'kept',
      consumed_by uuid NULL,
      created_at  timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT signals_pkey PRIMARY KEY (id),
      CONSTRAINT signals_run_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE RESTRICT,
      CONSTRAINT signals_step_fkey FOREIGN KEY (consumed_by) REFERENCES steps (id) ON DELETE RESTRICT,
      CONSTRAINT signals_dedupe_unique UNIQUE (run_id, name, dedupe_key),
      CONSTRAINT signals_status_check CHECK (status IN ('kept','consumed')),
      CONSTRAINT signals_consumed_check CHECK ((status = 'consumed') = (consumed_by IS NOT NULL))
    );
    CREATE INDEX signals_kept_index ON signals (run_id, name, created_at) WHERE status = 'kept'`.execute(
    database,
  );
}

/**
 * Creates the workers and their leases.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createLeases(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE workers (
      id           uuid NOT NULL DEFAULT uuidv7(),
      release      text NOT NULL,
      pid          integer NOT NULL,
      slots        smallint NOT NULL,
      started_at   timestamptz(3) NOT NULL DEFAULT now(),
      heartbeat_at timestamptz(3) NOT NULL DEFAULT now(),
      stopped_at   timestamptz(3) NULL,
      CONSTRAINT workers_pkey PRIMARY KEY (id),
      CONSTRAINT workers_slots_check CHECK (slots > 0)
    );
    CREATE TABLE leases (
      kind        text NOT NULL,
      subject_id  uuid NOT NULL,
      worker_id   uuid NOT NULL,
      epoch       integer NOT NULL,
      token_hash  bytea NOT NULL,
      expires_at  timestamptz(3) NOT NULL,
      acquired_at timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT leases_pkey PRIMARY KEY (kind, subject_id),
      CONSTRAINT leases_worker_fkey FOREIGN KEY (worker_id) REFERENCES workers (id) ON DELETE RESTRICT,
      CONSTRAINT leases_kind_check CHECK (kind IN ('run','feed')),
      CONSTRAINT leases_token_hash_check CHECK (octet_length(token_hash) = 32)
    );
    CREATE INDEX leases_expires_index ON leases (expires_at);
    CREATE INDEX leases_worker_index ON leases (worker_id);
    REVOKE DELETE ON runs, steps, signals, workers FROM edgar_application;
    GRANT DELETE ON leases TO edgar_application`.execute(database);
}

/**
 * Creates the artifacts a run wrote under its folder.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createArtifacts(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE artifacts (
      id         uuid NOT NULL DEFAULT uuidv7(),
      run_id     uuid NOT NULL,
      step_id    uuid NULL,
      kind       text NOT NULL,
      path       text NOT NULL,
      sha256     bytea NOT NULL,
      bytes      bigint NOT NULL,
      created_at timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT artifacts_pkey PRIMARY KEY (id),
      CONSTRAINT artifacts_run_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE RESTRICT,
      CONSTRAINT artifacts_step_fkey FOREIGN KEY (step_id) REFERENCES steps (id) ON DELETE RESTRICT,
      CONSTRAINT artifacts_run_path_unique UNIQUE (run_id, path),
      CONSTRAINT artifacts_kind_check CHECK (kind IN ('transcript','diff','log','report','file')),
      CONSTRAINT artifacts_path_check CHECK (
        path <> '' AND path !~ '^/' AND path !~ '(^|/)[.][.](/|$)' AND strpos(path, chr(92)) = 0
      ),
      CONSTRAINT artifacts_sha256_check CHECK (octet_length(sha256) = 32),
      CONSTRAINT artifacts_bytes_check CHECK (bytes >= 0)
    );
    REVOKE DELETE ON artifacts FROM edgar_application`.execute(database);
}

/**
 * Creates the engine tables.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await createRuns(database);
  await createRunIndexes(database);
  await createSteps(database);
  await createStepEvents(database);
  await createSignals(database);
  await createLeases(database);
  await createArtifacts(database);
}

/**
 * Drops the engine tables in dependency order.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE artifacts;
    DROP TABLE leases;
    DROP TABLE workers;
    DROP TABLE signals;
    DROP TABLE step_events;
    DROP TABLE steps;
    DROP TABLE runs`.execute(database);
}
