import { shellTools } from '@edgar/runtime';

/** Claude's file tools and the Edgar tool each one is admitted as; Bash is the session's shell tool. */
const claudeTools: Readonly<Record<string, string | undefined>> = {
  Read: 'fs.read',
  Glob: 'fs.search',
  Grep: 'fs.search',
  Edit: 'fs.edit',
  MultiEdit: 'fs.edit',
  Write: 'fs.edit',
  NotebookEdit: 'fs.edit',
};

/** The Claude tools that only read. */
export const claudeReadOnly: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep']);

/**
 * Names the Edgar tool a Claude tool call is admitted as; a tool with no Edgar name keeps a `claude:` name, which no policy allows.
 * @param name The Claude tool name.
 * @param shellTool The Edgar shell tool the session holds.
 * @returns The Edgar tool name.
 */
export function guardToolOf(name: string, shellTool: string): string {
  return name === 'Bash' ? shellTool : (claudeTools[name] ?? `claude:${name}`);
}

/**
 * Lists the Claude tools that stand for a session's Edgar tools, for `--allowedTools`.
 * @param tools The session's Edgar tools.
 * @returns The Claude tool names, sorted.
 */
export function claudeToolsFor(tools: readonly string[]): readonly string[] {
  const held = new Set(tools);
  const files = Object.entries(claudeTools).flatMap(([name, tool]) =>
    tool !== undefined && held.has(tool) ? [name] : [],
  );
  const shell = tools.some((tool) => shellTools.has(tool)) ? ['Bash'] : [];
  return [...files, ...shell].toSorted();
}
