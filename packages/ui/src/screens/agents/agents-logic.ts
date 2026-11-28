import { formatCents } from '#ui/data-display/index';
import type { AgentGroup, AgentRow } from './types';

/** "6 agents · $412.80 this week": retired agents leave the count, never the spend. */
export const agentsSummary = (agents: readonly AgentRow[]): string => {
  const active = agents.filter((agent) => agent.group !== 'retired').length;
  const cents = agents.reduce((sum, agent) => sum + agent.costCents, 0);
  return `${active} ${active === 1 ? 'agent' : 'agents'} · ${formatCents(cents)} this week, the same figure as Usage`;
};

export const inGroup = (agents: readonly AgentRow[], group: AgentGroup): readonly AgentRow[] =>
  agents.filter((agent) => agent.group === group);

/** Agents whose name or role holds the query, ignoring case. */
export const matchAgents = (agents: readonly AgentRow[], query: string): readonly AgentRow[] => {
  const q = query.trim().toLowerCase();
  if (q === '') return agents;
  return agents.filter(
    (agent) => agent.name.toLowerCase().includes(q) || agent.role.toLowerCase().includes(q),
  );
};
