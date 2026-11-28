import { loadRegistry, syncPermanentAgents } from '@edgar/agents';
import { err, ok, type Problem, type Result } from '@edgar/core';
import type { Workspace } from '@edgar/configuration';
import { transaction, type Database } from '@edgar/database';
import type { Logger } from './logger';

/**
 * Syncs the workspace's permanent agents into the database at worker start; definitions that do not load are logged and left for the doctor's agents check.
 * @param workspace The loaded workspace, whose edgar.toml names the skills every agent loads.
 * @param database The worker's database.
 * @param logger Where the sync is logged.
 * @returns Nothing, or the database or corrupt-row failure that stops the start.
 */
export async function syncAgents(
  workspace: Workspace,
  database: Database,
  logger: Logger,
): Promise<Result<void, Problem>> {
  const registry = await loadRegistry(workspace.root, { forced: workspace.file.agents.skills });
  if (!registry.ok) {
    logger.log('warn', 'agents not synced', { codes: registry.error.map((entry) => entry.code) });
    return ok(undefined);
  }
  const synced = await transaction(database, (open) =>
    syncPermanentAgents(open, registry.value.agents),
  );
  if (!synced.ok) return err(synced.error);
  logger.log('info', 'agents synced', {
    changed: synced.value.agents
      .filter((agent) => agent.change !== 'unchanged')
      .map((agent) => agent.name),
    retired: synced.value.retired,
  });
  return ok(undefined);
}
