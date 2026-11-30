import type { ToolName } from '../definitions/names';

/** Every mode a run can be started in; only trusted code picks it. */
export const runModes = [
  'interactive',
  'feeder_team',
  'feeder_outside',
  'reviewer',
  'bouncer',
  'investigate',
] as const;

/** The mode of a run. */
export type RunMode = (typeof runModes)[number];

/** The tools each run mode allows, sorted; outside text gets no write tool and never reads the project's logs, so it cannot steer internal log lines into a public pull request. */
export const modeTools = {
  interactive: ['fs.edit', 'fs.read', 'fs.search', 'memory.capture', 'memory.recall', 'shell'],
  feeder_team: ['fs.edit', 'fs.read', 'fs.search', 'logs.read', 'memory.recall', 'shell'],
  feeder_outside: ['fs.read', 'fs.search', 'memory.recall'],
  reviewer: ['fs.read', 'fs.search', 'shell.readonly'],
  bouncer: ['fs.read', 'fs.search', 'shell.scratch'],
  investigate: ['logs.read', 'memory.recall'],
} as const satisfies Record<RunMode, readonly ToolName[]>;

/**
 * Lists the tools an agent may use in a run: the tools it names that the mode allows.
 * @param tools The tools the agent names.
 * @param mode The run's mode.
 * @returns The tools, sorted.
 */
export function effectiveTools(tools: readonly ToolName[], mode: RunMode): readonly ToolName[] {
  const allowed: readonly ToolName[] = modeTools[mode];
  return [...new Set(tools)].filter((tool) => allowed.includes(tool)).toSorted();
}
