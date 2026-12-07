import type { AgentDefinition } from '@edgar/agents';
import type { Workspace } from '@edgar/configuration';
import {
  err,
  ok,
  problem,
  type Environment,
  type ExtensionMount,
  type Problems,
  type Result,
} from '@edgar/core';
import { parseDatabaseURL, withConnection, type DatabaseURL } from '@edgar/database';
import { modelOf, mountedProviders, type ModelProvider } from '@edgar/runtime';
import { errors } from '../error';
import { failures, pass, skip, type Check } from '../report/check';
import { providedRuntimes } from './agents';

/** Reads the models with a price in force, or undefined when the database has no prices yet because edgard never migrated it; replaced in tests. */
export type ReadPricedModels = (
  url: DatabaseURL,
) => Promise<Result<ReadonlySet<string> | undefined, Problems>>;

/**
 * Reads the model of one `prices` row.
 * @param row The row.
 * @returns The model, or none when the row has no text model.
 */
function modelIn(row: unknown): readonly string[] {
  if (typeof row !== 'object' || row === null || !('model' in row)) return [];
  return typeof row.model === 'string' ? [row.model] : [];
}

/**
 * Says whether the row of a `to_regclass` lookup found its table.
 * @param row The row.
 * @returns Whether the table exists.
 */
export function found(row: unknown): boolean {
  return typeof row === 'object' && row !== null && 'found' in row && row.found === true;
}

/**
 * Connects once and reads the models with a price in force, as the model proxy does when a worker starts; a database with no prices table was never migrated, which edgard does on its first start.
 * @param url The parsed database URL.
 * @returns The priced models, undefined before the first migration, or every problem.
 */
async function readPricedModels(
  url: DatabaseURL,
): Promise<Result<ReadonlySet<string> | undefined, Problems>> {
  const result = await withConnection(url, async (query) => {
    const [table] = await query("SELECT to_regclass('prices') IS NOT NULL AS found");
    if (!found(table)) return undefined;
    const rows = await query('SELECT DISTINCT model FROM prices WHERE effective_at <= now()');
    return new Set(rows.flatMap(modelIn));
  });
  return result.ok ? ok(result.value) : err(result.error);
}

/**
 * Lists each agent with the model ids it names: its model and its fallback model.
 * @param agents The agents.
 * @param providers The model providers of the mounted runtimes, whose short model names are read.
 * @returns One pair per agent and model.
 */
function namedModels(
  agents: readonly AgentDefinition[],
  providers: readonly ModelProvider[],
): readonly [string, string][] {
  return agents.flatMap(({ frontmatter }) =>
    [frontmatter.model, frontmatter.fallback_model].flatMap((model) =>
      model === undefined
        ? []
        : [[frontmatter.name, modelOf(model, providers)] satisfies [string, string]],
    ),
  );
}

/**
 * Checks that every model an agent names has a price in force, since the model proxy refuses a call to an unpriced model; an agent on a runtime nothing provides is left to its own check, since its provider's short model names are not known.
 * @param workspace The loaded workspace, or undefined when it did not load.
 * @param agents The agents, or undefined when they did not load.
 * @param mounts The mounted extensions, or undefined when the configuration did not load.
 * @param environment The workspace's variables.
 * @param read Reads the priced models.
 * @returns One pass, one failure per agent and unpriced model, or one skip.
 */
export async function checkPrices(
  workspace: Workspace | undefined,
  agents: readonly AgentDefinition[] | undefined,
  mounts: readonly Pick<ExtensionMount, 'runtime'>[] | undefined,
  environment: Environment,
  read: ReadPricedModels = readPricedModels,
): Promise<readonly Check[]> {
  const name = 'model prices';
  if (workspace === undefined) return [skip(name, 'skipped until the workspace loads')];
  if (agents === undefined) return [skip(name, 'skipped until the agents load')];
  if (mounts === undefined) return [skip(name, 'skipped until the extensions load')];
  const provided = providedRuntimes(mounts);
  const runnable = agents.filter(({ frontmatter }) => provided.has(frontmatter.runtime));
  const named = namedModels(runnable, mountedProviders(mounts));
  if (named.length === 0) return [skip(name, 'no agent on a mounted runtime names a model')];
  const variable = workspace.file.database.url_variable;
  const url = parseDatabaseURL(environment[variable] ?? '', variable);
  if (!url.ok) return [skip(name, 'skipped until the database URL is set')];
  const priced = await read(url.value);
  if (!priced.ok) return failures(name, priced.error);
  const models = priced.value;
  if (models === undefined)
    return [skip(name, 'skipped until edgard applies the migrations, on its first start')];
  const missing = named.filter(([, model]) => !models.has(model));
  if (missing.length > 0)
    return failures(
      name,
      missing.map(([agent, model]) =>
        problem(errors, 'error_model_price_missing', { agent, model }),
      ),
    );
  return [pass(name, [...new Set(named.map(([, model]) => model))].toSorted().join(', '))];
}
