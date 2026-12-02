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
const claudeReadOnly: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep']);

/** The name Claude knows the host's tool server by. */
const toolServer = 'edgar';

/**
 * Tells a tool a mount offers, whose name joins the mount id and the tool's own name by two underscores, from EDGAR's own.
 * @param tool The tool name.
 * @returns Whether a mount offers it.
 */
function isMounted(tool: string): boolean {
  return tool.includes('__');
}

/**
 * Reads the mounted tool a Claude tool call is for; EDGAR's own tools are never served by the host, so a call that names one this way is not read as it.
 * @param name The Claude tool name.
 * @returns The mounted tool's name, or undefined for any other tool.
 */
function mountedToolOf(name: string): string | undefined {
  const prefix = `mcp__${toolServer}__`;
  const tool = name.startsWith(prefix) ? name.slice(prefix.length) : '';
  return isMounted(tool) ? tool : undefined;
}

/**
 * Tells whether a Claude tool call only reads: Claude's reading tools, and every tool a mount offers.
 * @param name The Claude tool name.
 * @returns Whether it only reads.
 */
export function readsOnly(name: string): boolean {
  return claudeReadOnly.has(name) || mountedToolOf(name) !== undefined;
}

/**
 * Builds the MCP servers of a session: the host's tool server, loaded before the first turn and never behind a tool search, when the session holds a tool a mount offers, else none.
 * @param tools The session's Edgar tools.
 * @param command The command that serves the session's tools.
 * @returns The servers by name.
 */
export function toolServersFor(
  tools: readonly string[],
  command: readonly string[],
): Record<string, { type: 'stdio'; alwaysLoad: true; command: string; args: string[] }> {
  const [program, ...args] = command;
  if (program === undefined || !tools.some(isMounted)) return {};
  return { [toolServer]: { type: 'stdio', alwaysLoad: true, command: program, args } };
}

/**
 * Names the Edgar tool a Claude tool call is admitted as; a tool a mount offers is admitted under its own name, and one with no Edgar name keeps a `claude:` name, which no policy allows.
 * @param name The Claude tool name.
 * @param shellTool The Edgar shell tool the session holds.
 * @returns The Edgar tool name.
 */
export function guardToolOf(name: string, shellTool: string): string {
  return name === 'Bash'
    ? shellTool
    : (claudeTools[name] ?? mountedToolOf(name) ?? `claude:${name}`);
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
