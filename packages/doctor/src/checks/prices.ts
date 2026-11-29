import { modelOf, type AgentDefinition } from '@edgar/agents';
import type { Workspace } from '@edgar/configuration';
import { err, ok, problem, type Environment, type Problems, type Result } from '@edgar/core';
import { parseDatabaseURL, withConnection, type DatabaseURL } from '@edgar/database';
import { errors } from '../error';
import { failures, pass, skip, type Check } from '../report/check';

/** Reads the models with a price in force; replaced in tests. */
export type ReadPricedModels = (url: DatabaseURL) => Promise<Result<ReadonlySet<string>, Problems>>;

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
 * Connects once and reads the models with a price in force, as the model proxy does when a worker starts.
 * @param url The parsed database URL.
 * @returns The priced models, or every problem.
 */
async function readPricedModels(url: DatabaseURL): Promise<Result<ReadonlySet<string>, Problems>> {
  const result = await withConnection(url, async (query) => {
    const rows = await query('SELECT DISTINCT model FROM prices WHERE effective_at <= now()');
    return new Set(rows.flatMap(modelIn));
  });
  return result.ok ? ok(result.value) : err(result.error);
}

/**
 * Lists each agent with the model ids it names: its model and its fallback model.
 * @param agents The agents.
 * @returns One pair per agent and model.
 */
function namedModels(agents: readonly AgentDefinition[]): readonly [string, string][] {
  return agents.flatMap(({ frontmatter }) =>
    [frontmatter.model, frontmatter.fallback_model].flatMap((model) =>
      model === undefined ? [] : [[frontmatter.name, modelOf(model)] satisfies [string, string]],
    ),
  );
}

/**
 * Checks that every model an agent names has a price in force, since the model proxy refuses a call to an unpriced model.
 * @param workspace The loaded workspace, or undefined when it did not load.
 * @param agents The agents, or undefined when they did not load.
 * @param environment The workspace's variables.
 * @param read Reads the priced models.
 * @returns One pass, one failure per agent and unpriced model, or one skip.
 */
export async function checkPrices(
  workspace: Workspace | undefined,
  agents: readonly AgentDefinition[] | undefined,
  environment: Environment,
  read: ReadPricedModels = readPricedModels,
): Promise<readonly Check[]> {
  const name = 'model prices';
  if (workspace === undefined) return [skip(name, 'skipped until the workspace loads')];
  if (agents === undefined) return [skip(name, 'skipped until the agents load')];
  const named = namedModels(agents);
  if (named.length === 0) return [skip(name, 'no agent names a model')];
  const variable = workspace.file.database.url_variable;
  const url = parseDatabaseURL(environment[variable] ?? '', variable);
  if (!url.ok) return [skip(name, 'skipped until the database URL is set')];
  const priced = await read(url.value);
  if (!priced.ok) return failures(name, priced.error);
  const missing = named.filter(([, model]) => !priced.value.has(model));
  if (missing.length > 0)
    return failures(
      name,
      missing.map(([agent, model]) =>
        problem(errors, 'error_model_price_missing', { agent, model }),
      ),
    );
  return [pass(name, [...new Set(named.map(([, model]) => model))].toSorted().join(', '))];
}
