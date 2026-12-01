import { formatCents } from '#ui/data-display/index';
import type { AgentFilters, AgentGroup, AgentRow, AgentWeek } from './types';

/** "6 agents · $412.80 estimated in the last 7 days": retired agents leave the count, never the spend; without costs, only the count. */
export const agentsSummary = (agents: readonly AgentRow[]): string => {
  const active = agents.filter((agent) => agent.group !== 'retired').length;
  const count = `${active} ${active === 1 ? 'agent' : 'agents'}`;
  if (!agents.every((agent) => agent.costCents !== undefined)) return count;
  const cents = agents.reduce((sum, agent) => sum + (agent.costCents ?? 0), 0);
  return `${count} · ${formatCents(cents)} estimated in the last 7 days`;
};

export const inGroup = (agents: readonly AgentRow[], group: AgentGroup): readonly AgentRow[] =>
  agents.filter((agent) => agent.group === group);

/**
 * The share of ended sessions that completed.
 * @param week The agent's last seven days.
 * @returns The share from 0 to 100, or null before any session ended.
 */
export const successOf = (week: AgentWeek): number | null =>
  week.finished === 0 ? null : Math.round((week.completed / week.finished) * 100);

/** Agents whose name or role holds the query, ignoring case. */
export const matchAgents = (agents: readonly AgentRow[], query: string): readonly AgentRow[] => {
  const q = query.trim().toLowerCase();
  if (q === '') return agents;
  return agents.filter(
    (agent) => agent.name.toLowerCase().includes(q) || agent.role.toLowerCase().includes(q),
  );
};

/**
 * Agents that pass every filter set: the runtime, the model, and whether they worked this week.
 * @param agents Every agent.
 * @param filters The filters set.
 * @returns The agents kept, in their order.
 */
export const filterAgents = (
  agents: readonly AgentRow[],
  filters: AgentFilters,
): readonly AgentRow[] =>
  agents.filter(
    (agent) =>
      (filters.runtime === undefined || agent.runtime === filters.runtime) &&
      (filters.model === undefined || agent.model === filters.model) &&
      (filters.activity === undefined ||
        (filters.activity === 'active') === agent.week.sessions > 0),
  );

/**
 * The values one filter offers: each one the agents use, with how many use it, most used first.
 * @param agents Every agent.
 * @param key The runtime or the model.
 * @returns The choices.
 */
export const choicesOf = (
  agents: readonly AgentRow[],
  key: 'runtime' | 'model',
): readonly { readonly value: string; readonly label: string }[] => {
  const counts = new Map<string, number>();
  for (const agent of agents) counts.set(agent[key], (counts.get(agent[key]) ?? 0) + 1);
  return [...counts.entries()]
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([value, count]) => ({ value, label: `${value} · ${count}` }));
};
