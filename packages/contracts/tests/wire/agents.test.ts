import { describe, expect, it } from 'bun:test';
import type { z } from 'zod';
import {
  AgentDetail,
  AgentQuery,
  Agents,
  AgentsQuery,
  routes,
  Usage,
  UsageQuery,
} from '../../src/index';

const hash = 'a'.repeat(64);

describe('agent wire types', () => {
  it('serves the agents to admins only at /v1/agents and one agent by name at /v1/agent', () => {
    expect([
      [routes.agentsList.method, routes.agentsList.path, routes.agentsList.role],
      [routes.agentsGet.method, routes.agentsGet.path, routes.agentsGet.role],
      [routes.agentsList.cli, routes.agentsGet.cli],
      [routes.agentsList.mcp, routes.agentsGet.mcp],
    ]).toEqual([
      ['GET', '/v1/agents', 'admin'],
      ['GET', '/v1/agent', 'admin'],
      [{ command: ['agents'] }, { command: ['agents', 'show'] }],
      [false, false],
    ]);
  });

  it('carries the longest name a mounted tool may have', () => {
    const agent = {
      name: 'planner',
      description: 'Plans.',
      file: 'agents/planner/AGENT.md',
      runtime: 'claude-code',
      model: 'claude-sonnet-5-5',
      memory: { project: 'none', agent: 'none' },
      tools: [`${'m'.repeat(63)}__${'t'.repeat(48)}`],
      definitionSha256: hash,
      week: { sessions: 0, finished: 0, completed: 0, costCents: null, lastAt: null },
    };
    expect(Agents.safeParse({ agents: [agent], nextCursor: null }).success).toBe(true);
  });

  it('pages the agents by the last name shown, 50 at a time by default', () => {
    expect([
      AgentsQuery.parse({}),
      [
        `${AgentsQuery.parse({ cursor: 'planner', limit: '2' }).cursor}`,
        AgentsQuery.parse({ limit: '2' }).limit,
      ],
      AgentsQuery.safeParse({ limit: 201 }).success,
      Agents.parse({ agents: [], nextCursor: null }),
    ]).toEqual([{ limit: 50 }, ['planner', 2], false, { agents: [], nextCursor: null }]);
  });

  it('takes an agent name and refuses anything else', () => {
    expect([
      AgentQuery.safeParse({ name: 'reviewer', cursor: '12' }).success,
      AgentQuery.safeParse({ name: 'Reviewer' }).success,
      AgentQuery.safeParse({ name: 'reviewer', extra: 1 }).success,
    ]).toEqual([true, false, false]);
  });

  it('parses an agent with its skills, instructions and recent sessions', () => {
    const detail: z.input<typeof AgentDetail> = {
      name: 'reviewer',
      description: 'Reviews a change.',
      file: 'agents/reviewer/AGENT.md',
      runtime: 'codex',
      model: 'gpt-5',
      memory: { project: 'recall', agent: 'none' },
      tools: ['fs.read'],
      definitionSha256: hash,
      week: { sessions: 2, finished: 2, completed: 1, costCents: 40, lastAt: null },
      skills: [{ name: 'edgar', description: 'How Edgar works.', builtIn: true, forced: true }],
      instructions: '# Reviewer',
      sessions: [],
      nextCursor: null,
    };
    expect(AgentDetail.parse(detail)).toEqual(detail);
  });
});

describe('usage wire types', () => {
  it('groups by run, step and model too, and counts runs, runtimes and steps per row', () => {
    const row = {
      key: 'plan',
      project: null,
      cents: 12,
      inputTokens: 100,
      outputTokens: 10,
      runs: 2,
      runtimes: ['codex'],
      steps: ['plan'],
    };
    expect([
      ['run', 'step', 'model'].map(
        (by) => UsageQuery.safeParse({ from: '2026-01-01', to: '2026-01-02', by }).success,
      ),
      Usage.parse({ rows: [row], count: 3, totalCents: 12, nextCursor: 'plan' }).rows,
      UsageQuery.parse({ from: '2026-01-01', to: '2026-01-02' }),
    ]).toEqual([
      [true, true, true],
      [row],
      { from: '2026-01-01', to: '2026-01-02', zone: 'UTC', by: 'day', limit: 50 },
    ]);
  });
});
