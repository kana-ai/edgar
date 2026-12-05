import { routes } from '@edgar/contracts';
import { parseAgent, skillName, type AgentDefinition, type SkillHandle } from '@edgar/agents';
import { err, ok } from '@edgar/core';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  agentSkillsOf,
  agentSummaryOf,
  agentsPageOf,
  createAgentsGet,
  createAgentsList,
  quietWeek,
  sessionsSeen,
  type AgentsDependencies,
} from '../../src/handlers/agents';
import { contextOf, unreachableDatabase } from './seed';

const database = unreachableDatabase();

afterAll(async () => {
  await database.destroy();
});

/**
 * Parses an AGENT.md the way the registry does.
 * @param name The agent's name and folder.
 * @param skills The skills its front matter names.
 * @returns The definition.
 */
function agentOf(name: string, skills: readonly string[]): AgentDefinition {
  const text = [
    '---',
    `name: ${name}`,
    'description: Reviews each change.',
    'runtime: codex',
    'model: gpt-5',
    'tools: [fs.read, fs.search]',
    `skills: [${skills.join(', ')}]`,
    'memory: { project: recall+capture }',
    '---',
    '# Reviewer',
    '',
  ].join('\n');
  const parsed = parseAgent(`agents/${name}/AGENT.md`, name, text);
  if (!parsed.ok) throw new Error(`the ${name} fixture does not parse`);
  return parsed.value;
}

/**
 * Builds a catalog skill.
 * @param name The skill's name.
 * @param description What it is for.
 * @returns The handle.
 */
function skillOf(name: string, description: string): SkillHandle {
  return {
    name: skillName.parse(name),
    headings: [],
    description,
    read: async () => ok(''),
    copy: async () => ok(undefined),
  };
}

const catalog = [skillOf('edgar', 'How Edgar works.'), skillOf('house-rules', 'The house rules.')];
const reviewer = agentOf('reviewer', ['edgar', 'house-rules']);
const planner = agentOf('planner', ['edgar']);
const week = {
  sessions: 3,
  finished: 2,
  completed: 1,
  costCents: 41,
  lastAt: '2026-01-02T10:00:00.000Z',
};

describe('agentSummaryOf', () => {
  test('describes an agent by its front matter, file and definition hash, with its week', () => {
    expect(
      routes.agentsList.output.shape.agents.element.parse(agentSummaryOf(reviewer, week, true)),
    ).toEqual({
      name: 'reviewer',
      description: 'Reviews each change.',
      file: 'agents/reviewer/AGENT.md',
      runtime: 'codex',
      model: 'gpt-5',
      memory: { project: 'recall+capture', agent: 'none' },
      tools: ['fs.read', 'fs.search'],
      definitionSha256: reviewer.definitionSha256,
      week,
    });
  });
});

describe('agent costs', () => {
  const session = {
    sessionId: '0195f0a0-0000-7000-8000-0000000000e1',
    runId: '0195f0a0-0000-7000-8000-0000000000a1',
    ticket: 'WEB-1',
    source: 'linear',
    title: 'Fix the login page',
    runState: 'succeeded',
    model: 'gpt-5',
    outcome: 'completed',
    costCents: 41,
    openedAt: '2026-01-02T10:00:00.000Z',
  } as const;

  test("shows a reader who may not see costs no week's cost and no session cost, and an Admin both", () => {
    expect([
      agentSummaryOf(reviewer, week, false).week.costCents,
      sessionsSeen([session], false).map((seen) => seen.costCents),
      agentSummaryOf(reviewer, week, true).week.costCents,
      sessionsSeen([session], true).map((seen) => seen.costCents),
    ]).toEqual([null, [null], 41, [41]]);
  });
});

describe('agentSkillsOf', () => {
  test("marks Edgar's own skills as built in and the edgar.toml ones as forced", () => {
    expect(agentSkillsOf(reviewer, catalog, ['edgar'])).toEqual([
      { name: 'edgar', description: 'How Edgar works.', builtIn: true, forced: true },
      { name: 'house-rules', description: 'The house rules.', builtIn: false, forced: false },
    ]);
  });
});

describe('agentsPageOf', () => {
  test('pages by name: the second page starts after the first and ends the list', () => {
    const one = agentsPageOf([planner, reviewer], { limit: 1 });
    const two = agentsPageOf([planner, reviewer], { limit: 1, cursor: one.nextCursor ?? '' });
    const named = (page: typeof one) => [
      page.shown.map((agent) => `${agent.frontmatter.name}`),
      page.nextCursor === null ? null : `${page.nextCursor}`,
    ];
    expect([named(one), named(two)]).toEqual([
      [['planner'], 'planner'],
      [['reviewer'], null],
    ]);
  });

  test('answers an empty week for an agent with no sessions', () => {
    expect(quietWeek).toEqual({
      sessions: 0,
      finished: 0,
      completed: 0,
      costCents: 0,
      lastAt: null,
    });
  });
});

describe('agent handlers', () => {
  const broken: AgentsDependencies = {
    database,
    forcedSkills: [],
    loadAgents: async () =>
      err([
        {
          code: 'error_skill_unknown',
          kind: 'invalid',
          message: 'agents/x/AGENT.md names skill y.',
          fix: 'Fix it.',
        },
      ]),
  };
  const loaded = {
    database,
    forcedSkills: ['edgar'],
    loadAgents: async () => ok({ agents: [planner, reviewer], skills: catalog }),
    titles: new Map<string, string>(),
  };

  test("refuse with the registry's problems when the agent files do not load", async () => {
    const context = await contextOf('vic@example.com', { default_role: 'viewer' });
    const list = await createAgentsList(broken)({ limit: 50 }, context);
    expect(list).toEqual({
      ok: false,
      error: {
        code: 'error_agents_unloadable',
        kind: 'unavailable',
        message: 'The agent definitions did not load: agents/x/AGENT.md names skill y.',
        fix: 'Run edgar doctor on the server and fix the files it names.',
      },
    });
  });

  test('refuse an agent the workspace does not define', async () => {
    const context = await contextOf('vic@example.com', { default_role: 'viewer' });
    const query = routes.agentsGet.input.parse({ name: 'nobody' });
    expect(await createAgentsGet(loaded)(query, context)).toEqual({
      ok: false,
      error: {
        code: 'error_agent_not_found',
        kind: 'not_found',
        message: 'No agent nobody is defined in the workspace.',
        fix: 'List the agents with edgar agents, or add agents/nobody/AGENT.md.',
      },
    });
  });
});
