import type { Generated } from 'kysely';
import type { Json } from './json';

/** The run states the `runs_status_check` constraint allows. */
export const runStatuses = [
  'pending',
  'claimed',
  'running',
  'waiting',
  'succeeded',
  'failed',
  'cancelled',
  'parked',
] as const;

/** The states each run state may move to, which the `runs_move_check` trigger enforces; finished states move nowhere. */
export const runMoves = {
  pending: ['claimed', 'cancelled', 'failed'],
  claimed: ['running', 'pending', 'cancelled', 'parked'],
  running: ['waiting', 'pending', 'succeeded', 'failed', 'cancelled', 'parked'],
  waiting: ['pending', 'failed', 'cancelled'],
  parked: ['pending', 'cancelled', 'failed'],
  succeeded: [],
  failed: [],
  cancelled: [],
} as const satisfies Record<(typeof runStatuses)[number], readonly (typeof runStatuses)[number][]>;

/** What a waiting run waits on. */
export const runWaits = ['person', 'signal', 'time'] as const;

/** The step kinds. */
export const stepKinds = ['local', 'remote', 'agent', 'wait'] as const;

/** How the UI shows a step. */
export const stepDisplays = ['model', 'tool', 'commit', 'hidden'] as const;

/** The step states the `steps_status_check` constraint allows. */
export const stepStatuses = [
  'pending',
  'running',
  'waiting',
  'unknown',
  'succeeded',
  'failed',
  'cancelled',
] as const;

/** How a remote step's unknown outcome is resolved. */
export const deliveries = ['idempotent', 'lookup'] as const;

/** Every journal event type, the list the `step_events_type_check` constraint spells out. */
export const eventTypes = [
  'run_created',
  'run_claimed',
  'run_started',
  'run_waiting',
  'run_woken',
  'run_requeued',
  'run_parked',
  'run_resumed',
  'run_cancel_requested',
  'run_cancelled',
  'run_succeeded',
  'run_failed',
  'step_started',
  'step_intent',
  'step_unsent',
  'step_succeeded',
  'step_retry',
  'step_failed',
  'step_unknown',
  'step_looked_up',
  'step_cancelled',
  'signal_kept',
  'signal_consumed',
  'budget_stop',
  'delivery_dead',
  'run_crashed',
  'delivery_skipped',
] as const;

/** Who caused a journal event. */
export const actorKinds = ['engine', 'worker', 'member', 'feeder', 'agent'] as const;

/** The signal states; refused, from 0020, is a signal its wait could not read, which no longer holds its dedupe key; taken, from 0066, is a comment kept for a busy run that the comment intake acted on. */
export const signalStatuses = ['kept', 'consumed', 'refused', 'taken'] as const;

/** What a lease holds. */
export const leaseKinds = ['run', 'feed'] as const;

/** The artifact kinds. */
export const artifactKinds = ['transcript', 'diff', 'log', 'report', 'file'] as const;

/** The `runs` table: the authoritative state of each run. */
export interface RunsTable {
  readonly id: Generated<string>;
  readonly project_id: string;
  readonly workflow: string;
  readonly workflow_fingerprint: string;
  readonly release: string;
  readonly trigger_key: string;
  readonly title: string;
  readonly ticket: string | null;
  readonly requested_by: string | null;
  readonly retry_of: string | null;
  readonly retry_from_stage: number | null;
  readonly status: Generated<(typeof runStatuses)[number]>;
  readonly epoch: Generated<number>;
  readonly event_count: Generated<number>;
  readonly internal_retries: Generated<number>;
  readonly waiting_on: (typeof runWaits)[number] | null;
  readonly wait_signal: string | null;
  readonly wake_at: Date | null;
  readonly ready_at: Generated<Date>;
  readonly cancel_requested_at: Date | null;
  readonly budget_micro_usd: number;
  readonly spent_micro_usd: Generated<number>;
  readonly deadline_at: Date;
  readonly deadline_seconds: number | null;
  readonly settings: Json;
  readonly input: Json;
  readonly failure: Json | null;
  readonly park_reason: string | null;
  readonly priority: Generated<number>;
  readonly created_at: Generated<Date>;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
  readonly updated_at: Generated<Date>;
}

/** The `steps` table: the authoritative state of each step of a run. */
export interface StepsTable {
  readonly id: Generated<string>;
  readonly run_id: string;
  readonly name: string;
  readonly seq: number;
  readonly iteration: Generated<number>;
  readonly stage: number;
  readonly kind: (typeof stepKinds)[number];
  readonly display: (typeof stepDisplays)[number];
  readonly status: Generated<(typeof stepStatuses)[number]>;
  readonly attempt: Generated<number>;
  readonly max_attempts: number;
  readonly delivery: (typeof deliveries)[number] | null;
  readonly call_key: string | null;
  readonly possibly_sent: Generated<boolean>;
  readonly ready_at: Generated<Date>;
  readonly input: Json | null;
  readonly output: Json | null;
  readonly failure: Json | null;
  readonly jump_to: string | null;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
  readonly created_at: Generated<Date>;
}

/** The `step_events` table: the append-only journal, one row per state change. */
export interface StepEventsTable {
  readonly run_id: string;
  readonly n: number;
  readonly step_id: string | null;
  readonly epoch: number;
  readonly type: (typeof eventTypes)[number];
  readonly actor_kind: (typeof actorKinds)[number];
  readonly actor_id: string;
  readonly release: string;
  readonly data: Json;
  readonly at: Generated<Date>;
}

/** The `signals` table: signals kept for a run until a wait step consumes or refuses them. */
export interface SignalsTable {
  readonly id: Generated<string>;
  readonly run_id: string;
  readonly name: string;
  readonly dedupe_key: string;
  readonly payload: Json;
  readonly sent_by: string;
  readonly answered: Json | null;
  readonly status: Generated<(typeof signalStatuses)[number]>;
  readonly consumed_by: string | null;
  readonly created_at: Generated<Date>;
}

/** The `workers` table: one row per daemon process that claimed work. */
export interface WorkersTable {
  readonly id: Generated<string>;
  readonly release: string;
  readonly pid: number;
  readonly slots: number;
  readonly started_at: Generated<Date>;
  readonly heartbeat_at: Generated<Date>;
  readonly stopped_at: Date | null;
}

/** The `leases` table: who holds a run or a feed, at which epoch, until when. */
export interface LeasesTable {
  readonly kind: (typeof leaseKinds)[number];
  readonly subject_id: string;
  readonly worker_id: string;
  readonly epoch: number;
  readonly token_hash: Buffer;
  readonly expires_at: Date;
  readonly acquired_at: Generated<Date>;
}

/** The `artifacts` table: files a run wrote under its folder, and the public name of an evidence image the server shows without sign-in. */
export interface ArtifactsTable {
  readonly id: Generated<string>;
  readonly run_id: string;
  readonly step_id: string | null;
  readonly kind: (typeof artifactKinds)[number];
  readonly path: string;
  readonly sha256: Buffer;
  readonly bytes: number;
  readonly public_name: string | null;
  readonly created_at: Generated<Date>;
}

/** The `questions` table: what a run asked a person before its wait, with the options the wait accepts. */
export interface QuestionsTable {
  readonly id: Generated<string>;
  readonly run_id: string;
  readonly wait_step: string;
  readonly prompt: string;
  readonly options: Json;
  readonly recommendation: string | null;
  readonly asked_at: Generated<Date>;
}

/** The `watch_checks` table: when a waiting run's watch next checks it, and its failed checks in a row, null until a check judged or failed it. */
export interface WatchChecksTable {
  readonly run_id: string;
  readonly due_at: Date;
  readonly failures: number | null;
}

/** The `watch_sweeps` table: when a watch-wide sweep, such as the kept comments', runs next, and when an ended run's late watch checks it next, under `end:` and its id. */
export interface WatchSweepsTable {
  readonly name: string;
  readonly due_at: Date;
}

/** The tables of migrations 0004, 0013 and 0067, with the public names of 0027. */
export interface EngineTables {
  readonly runs: RunsTable;
  readonly steps: StepsTable;
  readonly step_events: StepEventsTable;
  readonly signals: SignalsTable;
  readonly workers: WorkersTable;
  readonly leases: LeasesTable;
  readonly artifacts: ArtifactsTable;
  readonly questions: QuestionsTable;
  readonly watch_checks: WatchChecksTable;
  readonly watch_sweeps: WatchSweepsTable;
}
