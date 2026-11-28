import { err, ok, type Result } from '@edgar/core';
import {
  agentRow,
  jsonb,
  parseRow,
  type CorruptRow,
  type DatabaseTransaction,
} from '@edgar/database';
import { sql } from 'kysely';
import type { AgentDefinition } from './agent';
import { agentId, type AgentId, type AgentName } from './names';

/** What syncing did to one permanent agent. */
export interface SyncedAgent {
  readonly id: AgentId;
  readonly name: AgentName;
  readonly definitionSha256: string;
  readonly change: 'created' | 'replaced' | 'unchanged';
}

/** The permanent agents after a sync, and the names retired because their file is gone. */
export interface SyncReport {
  readonly agents: readonly SyncedAgent[];
  readonly retired: readonly string[];
}

interface ActiveAgent {
  readonly id: AgentId;
  readonly name: string;
  readonly sha256: string;
}

/**
 * Reads the active permanent agents of the workspace.
 * @param open The open transaction.
 * @returns The agents by name, or the first corrupt row.
 */
async function activeAgents(
  open: DatabaseTransaction,
): Promise<Result<ReadonlyMap<string, ActiveAgent>, CorruptRow>> {
  const rows = await open
    .selectFrom('agents')
    .selectAll()
    .where('kind', '=', 'permanent')
    .where('project_id', 'is', null)
    .where('status', '=', 'active')
    .execute();
  const active = new Map<string, ActiveAgent>();
  for (const row of rows) {
    const parsed = parseRow(agentRow, 'agents', row.id, row);
    if (!parsed.ok) return parsed;
    const sha256 = parsed.value.definition_sha256.toString('hex');
    active.set(parsed.value.name, {
      id: agentId.parse(parsed.value.id),
      name: parsed.value.name,
      sha256,
    });
  }
  return ok(active);
}

/**
 * Retires one agent row; sessions pinned to it keep it.
 * @param open The open transaction.
 * @param id The agent.
 * @returns Nothing.
 */
async function retire(open: DatabaseTransaction, id: AgentId): Promise<void> {
  await open
    .updateTable('agents')
    .set({ status: 'retired', retired_at: sql<Date>`now()` })
    .where('id', '=', id)
    .execute();
}

/**
 * Inserts one permanent agent row holding its parsed definition and hash.
 * @param open The open transaction.
 * @param agent The definition.
 * @returns The new row's id.
 */
async function insert(open: DatabaseTransaction, agent: AgentDefinition): Promise<AgentId> {
  const row = await open
    .insertInto('agents')
    .values({
      name: agent.frontmatter.name,
      kind: 'permanent',
      definition_path: agent.file,
      definition: jsonb({ frontmatter: agent.frontmatter, instructions: agent.instructions }),
      definition_sha256: Buffer.from(agent.definitionSha256, 'hex'),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return agentId.parse(row.id);
}

/**
 * Syncs the workspace's permanent agents into `agents`: a new file adds a row, a changed file retires the old row and adds one, a removed file retires its row, an unchanged file writes nothing.
 * @param open The open transaction; syncs are serialised by a transaction lock.
 * @param agents The definitions loaded from the workspace.
 * @returns What changed, or the first corrupt row.
 */
export async function syncPermanentAgents(
  open: DatabaseTransaction,
  agents: readonly AgentDefinition[],
): Promise<Result<SyncReport, CorruptRow>> {
  await sql`SELECT pg_advisory_xact_lock(hashtext('edgar.agents.sync'))`.execute(open);
  const active = await activeAgents(open);
  if (!active.ok) return err(active.error);
  const synced: SyncedAgent[] = [];
  for (const agent of agents) {
    const name = agent.frontmatter.name;
    const existing = active.value.get(name);
    const base = { name, definitionSha256: agent.definitionSha256 };
    if (existing?.sha256 === agent.definitionSha256) {
      synced.push({ ...base, id: existing.id, change: 'unchanged' });
      continue;
    }
    if (existing !== undefined) await retire(open, existing.id);
    const id = await insert(open, agent);
    synced.push({ ...base, id, change: existing === undefined ? 'created' : 'replaced' });
  }
  const names = new Set<string>(agents.map((agent) => agent.frontmatter.name));
  const gone = [...active.value.values()].filter((agent) => !names.has(agent.name));
  for (const agent of gone) await retire(open, agent.id);
  return ok({ agents: synced, retired: gone.map((agent) => agent.name) });
}
