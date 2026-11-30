import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { ToolName } from '../definitions/names';
import { errors } from '../error';

/** Every built-in mode a run can be started in; only trusted code picks it. */
export const runModes = [
  'interactive',
  'feeder_team',
  'feeder_outside',
  'reviewer',
  'bouncer',
  'investigate',
] as const;

/** A built-in mode of a run. */
export type RunMode = (typeof runModes)[number];

/** The tools each built-in mode allows, sorted; outside text gets no write tool and never reads the project's logs, so it cannot steer internal log lines into a public pull request. */
const builtInModes = {
  interactive: ['fs.edit', 'fs.read', 'fs.search', 'memory.capture', 'memory.recall', 'shell'],
  feeder_team: ['fs.edit', 'fs.read', 'fs.search', 'logs.read', 'memory.recall', 'shell'],
  feeder_outside: ['fs.read', 'fs.search', 'memory.recall'],
  reviewer: ['fs.read', 'fs.search', 'shell.readonly'],
  bouncer: ['fs.read', 'fs.search', 'shell.scratch'],
  investigate: ['logs.read', 'memory.recall'],
} as const satisfies Record<RunMode, readonly ToolName[]>;

/** The tools each mode allows, sorted: every built-in mode, and the modes the workspace adds. */
export type ModeTable = Readonly<Record<RunMode, readonly ToolName[]>> &
  Readonly<Partial<Record<string, readonly ToolName[]>>>;

/**
 * Resolves the modes from the workspace's `[modes]`: the built-in modes, each one it names set to its tools, and each new name it adds, every list sorted and each tool once. The outside author's mode may only read, whatever the workspace says.
 * @param configured The `[modes]` table: tool names by mode.
 * @returns The modes, `error_mode_tool_unknown` for a tool no agent has, or `error_mode_outside_write` for a feeder_outside that would do more than read.
 */
export function resolveModes(
  configured: Readonly<Record<string, readonly string[]>>,
): Result<ModeTable, Problem> {
  const table: Record<string, readonly ToolName[]> = {};
  for (const [mode, names] of Object.entries(configured)) {
    const parsed = names.map((name) => ToolName.safeParse(name));
    const unknown = names.filter((_name, index) => parsed[index]?.success !== true);
    if (unknown.length > 0)
      return err(problem(errors, 'error_mode_tool_unknown', { mode, tools: unknown.join(', ') }));
    const tools = [...new Set(parsed.flatMap((tool) => (tool.success ? [tool.data] : [])))];
    const allowed: readonly ToolName[] = builtInModes.feeder_outside;
    const beyond = mode === 'feeder_outside' ? tools.filter((tool) => !allowed.includes(tool)) : [];
    if (beyond.length > 0)
      return err(problem(errors, 'error_mode_outside_write', { tools: beyond.join(', ') }));
    table[mode] = tools.toSorted();
  }
  return ok({ ...builtInModes, ...table });
}

/**
 * Lists the tools an agent may use in a run: the tools it names that the run's mode allows.
 * @param tools The tools the agent names.
 * @param allowed The tools the run's mode allows.
 * @returns The tools, sorted.
 */
export function effectiveTools(
  tools: readonly ToolName[],
  allowed: readonly ToolName[],
): readonly ToolName[] {
  return [...new Set(tools)].filter((tool) => allowed.includes(tool)).toSorted();
}
