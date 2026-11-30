import { describe, expect, test } from 'bun:test';
import { agentsSummary, inGroup, matchAgents } from '#ui/screens/agents/agents-logic';
import { AGENTS, AGENTS_RETIRED } from '#ui/screens/fixtures/agents';

describe('agentsSummary', () => {
  test('counts every live agent and the spend of the last 7 days', () => {
    expect(agentsSummary(AGENTS.agents)).toBe('6 agents · $412.80 estimated in the last 7 days');
  });

  test('a retired agent leaves the count but keeps its spend', () => {
    expect(agentsSummary(AGENTS_RETIRED.agents)).toBe(
      '5 agents · $412.80 estimated in the last 7 days',
    );
  });

  test('counts the agents only, with no spend, for a person who may not see costs', () => {
    const hidden = AGENTS.agents.map((agent) => ({ ...agent, costCents: undefined }));
    expect(agentsSummary(hidden)).toBe('6 agents');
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
