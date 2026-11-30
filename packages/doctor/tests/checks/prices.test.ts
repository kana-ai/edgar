import { AgentFrontmatter, type AgentDefinition } from '@edgar/agents';
import { WorkspaceFile, type Workspace } from '@edgar/configuration';
import { err, ok } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { checkPrices } from '../../src/checks/prices';

const workspace: Workspace = {
  root: '/w',
  file: WorkspaceFile.parse({ workspace: { name: 'team' } }),
  projects: [],
};
const environment = { EDGAR_DATABASE_URL: 'postgres://edgar:edgar@127.0.0.1:5432/edgar' };

/**
 * Builds an agent that names a model and maybe a fallback model.
 * @param name The agent's name.
 * @param model Its model.
 * @param fallback Its fallback model.
 * @returns The agent.
 */
function agent(name: string, model: string, fallback?: string): AgentDefinition {
  const frontmatter = AgentFrontmatter.parse({
    name,
    description: 'Does one thing.',
    runtime: 'claude-code',
    model,
    ...(fallback === undefined ? {} : { fallback_model: fallback }),
    memory: {},
  });
  return { file: `agents/${name}/AGENT.md`, frontmatter, instructions: '', definitionSha256: '' };
}

const priced = () => Promise.resolve(ok(new Set(['claude-sonnet-5-5', 'claude-opus-5-5'])));

describe('checkPrices', () => {
  test('passes when every model an agent names has a price, aliases read as their ids', async () => {
    const agents = [agent('planner', 'sonnet', 'opus'), agent('triage', 'claude-sonnet-5-5')];
    expect(await checkPrices(workspace, agents, environment, priced)).toEqual([
      { name: 'model prices', status: 'pass', detail: 'claude-opus-5-5, claude-sonnet-5-5' },
    ]);
  });

  test('fails once for each agent and model with no price', async () => {
    const agents = [agent('planner', 'sonnet', 'haiku'), agent('reviewer', 'gpt-5.5')];
    const checks = await checkPrices(workspace, agents, environment, priced);
    expect(checks.map((check) => [check.status, check.code])).toEqual([
      ['fail', 'error_model_price_missing'],
      ['fail', 'error_model_price_missing'],
    ]);
    expect(checks.map((check) => check.detail.includes('claude-haiku-5-5'))).toEqual([true, false]);
  });

  test('fails with the database failure when prices cannot be read', async () => {
    const down = () =>
      Promise.resolve(
        err([
          {
            code: 'error_database_unavailable' as const,
            kind: 'unavailable' as const,
            message: '',
            fix: '',
          },
        ]),
      );
    expect(
      await checkPrices(workspace, [agent('planner', 'sonnet')], environment, down),
    ).toMatchObject([{ name: 'model prices', status: 'fail', code: 'error_database_unavailable' }]);
  });

  test('skips until edgard first migrates a new database, which has no prices yet', async () => {
    const unmigrated = () => Promise.resolve(ok(undefined));
    expect(
      await checkPrices(workspace, [agent('planner', 'sonnet')], environment, unmigrated),
    ).toEqual([
      {
        name: 'model prices',
        status: 'skip',
        detail: 'skipped until edgard applies the migrations, on its first start',
      },
    ]);
  });

  test.each([
    ['the workspace did not load', undefined, [agent('planner', 'sonnet')], environment],
    ['the agents did not load', workspace, undefined, environment],
    ['no agent names a model', workspace, [], environment],
    ['the database URL is not set', workspace, [agent('planner', 'sonnet')], {}],
  ] as const)('skips, without reading prices, when %s', async (_why, loaded, agents, variables) => {
    const refuse = () => Promise.reject(new Error('must not read prices'));
    expect(await checkPrices(loaded, agents, variables, refuse)).toMatchObject([
      { name: 'model prices', status: 'skip' },
    ]);
  });
});
