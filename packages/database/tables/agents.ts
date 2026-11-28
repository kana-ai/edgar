import type { Generated } from 'kysely';
import type { Json } from './json';

/** Where an agent came from: an AGENT.md file, or a run that created it. */
export const agentKinds = ['permanent', 'dynamic'] as const;

/** The agent states the `agents_status_check` constraint allows. */
export const agentStatuses = ['active', 'retired'] as const;

/** The memory kinds the `memories_kind_check` constraint allows. */
export const memoryKinds = ['fact', 'decision', 'lesson', 'turn', 'code'] as const;

/** The memory states: project memory is proposed until an Operator accepts it. */
export const memoryStatuses = ['proposed', 'active', 'retired'] as const;

/** The `agents` table: one row per agent definition; a changed file retires the old row and adds a new one. */
export interface AgentsTable {
  readonly id: Generated<string>;
  readonly project_id: string | null;
  readonly name: string;
  readonly kind: (typeof agentKinds)[number];
  readonly definition_path: string | null;
  readonly definition: Json;
  readonly definition_sha256: Buffer;
  readonly created_by_run: string | null;
  readonly status: Generated<(typeof agentStatuses)[number]>;
  readonly created_at: Generated<Date>;
  readonly retired_at: Date | null;
}

/** The `memory_scopes` table: the lock, revision and caps of one project or agent scope. */
export interface MemoryScopesTable {
  readonly id: Generated<string>;
  readonly project_id: string;
  readonly agent_id: string | null;
  readonly revision: Generated<number>;
  readonly entries: Generated<number>;
  readonly bytes: Generated<number>;
}

/** The `memories` table: append-only entries with provenance, searched by BM25 and exact cosine. */
export interface MemoriesTable {
  readonly id: Generated<string>;
  readonly project_id: string;
  readonly agent_id: string | null;
  readonly kind: (typeof memoryKinds)[number];
  readonly status: (typeof memoryStatuses)[number];
  readonly title: string;
  readonly body: string;
  readonly tags: Generated<string[]>;
  readonly content_sha256: Buffer;
  readonly importance: Generated<number>;
  readonly embedding: string | null;
  readonly embedding_model: string | null;
  readonly actor: Json;
  readonly source_run_id: string | null;
  readonly created_at: Generated<Date>;
  readonly updated_at: Generated<Date>;
}

/** The tables of migration 0006. */
export interface AgentTables {
  readonly agents: AgentsTable;
  readonly memory_scopes: MemoryScopesTable;
  readonly memories: MemoriesTable;
}
