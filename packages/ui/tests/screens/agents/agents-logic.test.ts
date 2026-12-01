import { describe, expect, test } from 'bun:test';
import {
  agentsSummary,
  choicesOf,
  filterAgents,
  inGroup,
  matchAgents,
  successOf,
} from '#ui/screens/agents/agents-logic';
import { AGENTS, AGENTS_RETIRED } from '#ui/screens/fixtures/agents';

describe('agentsSummary', () => {
  test('counts every live agent and the spend of the last 7 days', () => {
    expect(agentsSummary(AGENTS.agents)).toBe('7 agents · $412.80 estimated in the last 7 days');
  });

  test('a retired agent leaves the count but keeps its spend', () => {
    expect(agentsSummary(AGENTS_RETIRED.agents)).toBe(
      '6 agents · $412.80 estimated in the last 7 days',
    );
  });

  test('counts the agents only, with no spend, for a person who may not see costs', () => {
    const hidden = AGENTS.agents.map((agent) => ({ ...agent, costCents: undefined }));
    expect(agentsSummary(hidden)).toBe('7 agents');
  });

  test('one agent is singular', () => {
    expect(agentsSummary(AGENTS.agents.slice(0, 1))).toStartWith('1 agent · ');
  });
});

describe('inGroup and matchAgents', () => {
  test('splits by group', () => {
    expect(inGroup(AGENTS.agents, 'temporary')).toHaveLength(2);
    expect(inGroup(AGENTS_RETIRED.agents, 'retired')).toHaveLength(1);
  });

  test('matches name or role, ignoring case and spaces', () => {
    expect(matchAgents(AGENTS.agents, '  REVIEWER ').map((agent) => agent.name)).toEqual([
      'Reviewer',
    ]);
    expect(matchAgents(AGENTS.agents, '')).toBe(AGENTS.agents);
    expect(matchAgents(AGENTS.agents, 'no such agent')).toEqual([]);
  });
});

describe('successOf', () => {
  test('is the share of ended sessions that completed, rounded', () => {
    expect(successOf({ sessions: 28, finished: 27, completed: 22 })).toBe(81);
  });

  test('is null before any session ended', () => {
    expect(successOf({ sessions: 1, finished: 0, completed: 0 })).toBeNull();
  });
});

describe('filterAgents and choicesOf', () => {
  test('keeps the agents that pass every filter set', () => {
    const names = (filters: Parameters<typeof filterAgents>[1]) =>
      filterAgents(AGENTS.agents, filters).map((agent) => agent.name);
    expect(names({})).toHaveLength(AGENTS.agents.length);
    expect(names({ runtime: 'codex' })).toEqual(['Reviewer']);
    expect(names({ model: 'sonnet', activity: 'active' })).toEqual([
      'Migration checker',
      'Queue load tester',
    ]);
    expect(names({ activity: 'idle' })).toEqual(['Answerer']);
    expect(names({ runtime: 'codex', activity: 'idle' })).toEqual([]);
  });

  test('offers each value in use with its count, most used first', () => {
    expect(choicesOf(AGENTS.agents, 'runtime')).toEqual([
      { value: 'claude-code', label: 'claude-code · 6' },
      { value: 'codex', label: 'codex · 1' },
    ]);
    expect(choicesOf(AGENTS.agents, 'model').map((choice) => choice.value)).toEqual([
      'opus',
      'sonnet',
      'gpt-5-codex',
    ]);
  });
});
