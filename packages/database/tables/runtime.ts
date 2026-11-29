import type { Generated } from 'kysely';
import type { Json } from './json';

/** The runtimes the `sessions_runtime_check` constraint allows; each is also an extension and AGENT.md name. */
export const sessionRuntimes = ['claude-code', 'claude-sdk', 'codex', 'edgar'] as const;

/** The session states the `sessions_status_check` constraint allows. */
export const sessionStatuses = ['open', 'closed', 'lost'] as const;

/** How a session's last turn ended, the list the `sessions_outcome_check` constraint spells out. */
export const sessionOutcomes = [
  'completed',
  'budget_stopped',
  'cancelled',
  'deadline',
  'failed',
  'output_incomplete',
  'lost',
] as const;

/** Every runtime event type, the list the `session_events_type_check` constraint spells out. */
export const sessionEventTypes = [
  'model.text',
  'tool.requested',
  'tool.decided',
  'tool.result',
  'usage',
  'turn.ended',
] as const;

/** The `prices` table: dated model prices in micro-dollars per million tokens, each with its source. */
export interface PricesTable {
  readonly id: Generated<string>;
  readonly model: string;
  readonly effective_at: Date;
  readonly input_micro_usd_per_mtok: number;
  readonly cache_read_micro_usd_per_mtok: number;
  readonly cache_write_micro_usd_per_mtok: number;
  readonly output_micro_usd_per_mtok: number;
  readonly source: string;
  readonly created_at: Generated<Date>;
}

/** The `sessions` table: one runtime session of an agent step, with the hashes it pinned. */
export interface SessionsTable {
  readonly id: Generated<string>;
  readonly run_id: string;
  readonly step_id: string;
  readonly parent_session_id: string | null;
  readonly agent_id: string | null;
  readonly runtime: (typeof sessionRuntimes)[number];
  readonly model: string;
  readonly provider_session: string | null;
  readonly prefix_sha256: Buffer;
  readonly definition_sha256: Buffer;
  readonly cap_micro_usd: number | null;
  readonly status: Generated<(typeof sessionStatuses)[number]>;
  readonly outcome: (typeof sessionOutcomes)[number] | null;
  readonly transcript_id: string | null;
  readonly opened_at: Generated<Date>;
  readonly closed_at: Date | null;
}

/** The `session_events` table: the append-only, redacted transcript of a session. */
export interface SessionEventsTable {
  readonly session_id: string;
  readonly n: number;
  readonly type: (typeof sessionEventTypes)[number];
  readonly data: Json;
  readonly at: Generated<Date>;
}

/** The `usage` table: one append-only row per upstream model request, keyed by the proxy's request key. */
export interface UsageTable {
  readonly session_id: string;
  readonly request_key: string;
  readonly run_id: string;
  readonly project_id: string;
  readonly model: string;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_read_tokens: number;
  readonly cache_write_tokens: number;
  readonly price_id: string | null;
  readonly cost_micro_usd: number;
  readonly complete: boolean;
  readonly recorded_at: Generated<Date>;
}

/** The providers the `credentials_provider_check` constraint allows. */
const credentialProviders = ['anthropic', 'openai'] as const;

/** The credential kinds the `credentials_kind_check` constraint allows. */
const credentialKinds = ['subscription', 'api_key'] as const;

/** The credential states the `credentials_state_check` constraint allows. */
const credentialStates = ['active', 'limited', 'broken', 'retired'] as const;

/** The `credentials` table: a member's sealed provider key or subscription token, retired and never deleted. */
export interface CredentialsTable {
  readonly id: Generated<string>;
  readonly member_id: string;
  readonly provider: (typeof credentialProviders)[number];
  readonly kind: (typeof credentialKinds)[number];
  readonly sealed: Buffer;
  readonly lent: Generated<boolean>;
  readonly state: Generated<(typeof credentialStates)[number]>;
  readonly limited_until: Date | null;
  readonly last_checked_at: Date | null;
  readonly created_at: Generated<Date>;
  readonly updated_at: Generated<Date>;
}

/** The `credential_usage` table: the stored credential that paid for one proxied request, keyed like `usage`. */
export interface CredentialUsageTable {
  readonly session_id: string;
  readonly request_key: string;
  readonly credential_id: string;
  readonly recorded_at: Generated<Date>;
}

/** The `stack_leases` table: the slot of its project's stack pool each run holds, one run per slot and one slot per run. */
export interface StackLeasesTable {
  readonly project: string;
  readonly slot: number;
  readonly run_id: string;
  readonly leased_at: Generated<Date>;
}

/** The tables of migrations 0007 and 0014, and the stack leases of 0027. */
export interface RuntimeTables {
  readonly prices: PricesTable;
  readonly sessions: SessionsTable;
  readonly session_events: SessionEventsTable;
  readonly usage: UsageTable;
  readonly credentials: CredentialsTable;
  readonly credential_usage: CredentialUsageTable;
  readonly stack_leases: StackLeasesTable;
}
