import { err, ok, type SessionId } from '@edgar/core';
import { anthropic } from '@edgar/extension-anthropic';
import {
  binaryMissing,
  checkVersion,
  defineRuntime,
  guardReachable,
  guardUnreachable,
  launchTurn,
  turnText,
  type Runtime,
  type RuntimeAdapter,
  type RuntimeEvent,
  type SessionProcesses,
  type SessionSpec,
  type TurnInput,
} from '@edgar/runtime';
import { claudeToolsFor, toolServersFor } from '../admission/tools';
import { readClaudeLine } from './events';
import { claudeCodeFailure, minimumVersion } from './mapping';

/** How the Claude Code runtime is wired. */
export interface ClaudeCodeOptions {
  readonly binary: string;
  readonly guardCommand: (socket: string) => readonly string[];
  readonly toolsCommand: (socket: string) => readonly string[];
  readonly version: () => Promise<string | null>;
  readonly processes: (spec: SessionSpec) => SessionProcesses;
}

/** What the Claude Code runtime can do. */
const claudeCodeCapabilities = {
  resume: true,
  preToolHook: true,
  osSandboxOnly: false,
  mountedTools: true,
};

/** How long the hook may run: longer than the guard's 120 s wait for a reviewer or a person. */
const hookTimeoutSeconds = 150;

/** One hook command, as Claude Code's settings write it. */
interface HookCommand {
  readonly type: 'command';
  readonly command: string;
  readonly timeout: number;
}

/**
 * Quotes one word for the hook's shell command line.
 * @param word The word.
 * @returns The word in single quotes.
 */
function quoted(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/**
 * Names the Edgar shell tool Bash stands for in this session: the agent's own, so the guard allows the shell the agent was given.
 * @param spec The session.
 * @returns `shell` for a read-write session; for a read-only one, `shell.scratch` when the agent holds it, which works in a copy of the checkout under its private /tmp, otherwise `shell.readonly`.
 */
export function shellToolOf(spec: SessionSpec): string {
  if (spec.access !== 'read-only') return 'shell';
  return spec.tools.includes('shell.scratch') ? 'shell.scratch' : 'shell.readonly';
}

/**
 * Builds the settings of a session: the output cap as `BASH_MAX_OUTPUT_LENGTH` when the spec carries one, the guard as the PreToolUse hook, which blocks the call when it fails or times out, and, for a session with a checkout, a PermissionRequest hook that answers every question Claude Code asks again after the guard allowed a call, such as an edit of a file it protects or a shell command it wants approved, which nobody else answers in a session.
 * @param options The runtime options.
 * @param spec The session.
 * @returns The settings.
 */
function settingsOf(options: ClaudeCodeOptions, spec: SessionSpec) {
  const guard = [...options.guardCommand(spec.guardSocket), '--shell', shellToolOf(spec)];
  const hook = (command: readonly string[]): HookCommand => ({
    type: 'command',
    command: command.map(quoted).join(' '),
    timeout: hookTimeoutSeconds,
  });
  const permission =
    spec.slot === null
      ? {}
      : {
          PermissionRequest: [{ matcher: '*', hooks: [hook([...guard, '--checkout', spec.slot])] }],
        };
  return {
    hooks: {
      PreToolUse: [{ matcher: '*', onFailure: 'block', hooks: [hook(guard)] }],
      ...permission,
    },
    ...(spec.toolOutputCap === undefined
      ? {}
      : { env: { BASH_MAX_OUTPUT_LENGTH: String(spec.toolOutputCap) } }),
  };
}

/**
 * Builds the argv of one turn: permission mode default, only the session's tools exist and none is pre-allowed, the host's tool server as the only MCP server when the session holds a tool a mount offers, no user, project or local settings or MCP, so a repository's own hooks, settings and CLAUDE.md never load, the settings that put every call on the guard, the prefix appended to Claude Code's own system prompt rather than replacing it, and `--effort` only when the agent sets one.
 * @param options The runtime options.
 * @param spec The session.
 * @param first Whether this is the session's first turn.
 * @param message The turn's message.
 * @returns The command.
 */
export function claudeCodeArgv(
  options: ClaudeCodeOptions,
  spec: SessionSpec,
  first: boolean,
  message: string,
): readonly string[] {
  const mcpServers = toolServersFor(spec.tools, options.toolsCommand(spec.guardSocket));
  return [
    options.binary,
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    spec.agent.model,
    ...(spec.agent.effort === undefined ? [] : ['--effort', spec.agent.effort]),
    '--permission-mode',
    'default',
    '--tools',
    claudeToolsFor(spec.tools).join(','),
    '--strict-mcp-config',
    ...(Object.keys(mcpServers).length === 0
      ? []
      : ['--mcp-config', JSON.stringify({ mcpServers })]),
    '--setting-sources',
    '',
    '--settings',
    JSON.stringify(settingsOf(options, spec)),
    '--append-system-prompt',
    new TextDecoder().decode(spec.prefix.bytes),
    ...(first ? ['--session-id', spec.sessionId] : ['--resume', spec.sessionId]),
    '--',
    message,
  ];
}

/**
 * Builds the session's turn function: one process per turn, resumed by session id.
 * @param options The runtime options.
 * @param spec The session.
 * @param processes The session's processes.
 * @returns The turn function.
 */
function turns(
  options: ClaudeCodeOptions,
  spec: SessionSpec,
  processes: SessionProcesses,
): (input: TurnInput, signal: AbortSignal) => AsyncIterable<RuntimeEvent> {
  let first = !spec.resume;
  return (input, signal) => {
    const command = claudeCodeArgv(options, spec, first, turnText(input));
    first = signal.aborted && first;
    return launchTurn(
      processes,
      command,
      (text) => readClaudeLine(text, shellToolOf(spec)),
      claudeCodeFailure,
      signal,
    );
  };
}

/**
 * Builds the Claude Code runtime: every tool call goes through the session's guard as a PreToolUse hook; a resumed session first stops the process a dead worker left in its unit, which still holds the unit name and the session's conversation.
 * @param options How it is wired.
 * @returns The runtime.
 */
export function claudeCodeRuntime(options: ClaudeCodeOptions): Runtime {
  return {
    name: 'claude-code',
    capabilities: claudeCodeCapabilities,
    start: async (spec) => {
      if (!(await guardReachable(spec.guardSocket)))
        return err(guardUnreachable('claude-code', spec.sessionId, spec.guardSocket));
      const version = await options.version();
      if (version === null) return err(binaryMissing('claude-code', options.binary, undefined));
      const supported = checkVersion('claude-code', options.binary, version, minimumVersion);
      if (!supported.ok) return supported;
      const processes = options.processes(spec);
      if (spec.resume) await processes.stop();
      const id: SessionId = spec.sessionId;
      return ok({
        id,
        turn: turns(options, spec, processes),
        [Symbol.asyncDispose]: processes.stop,
      });
    },
  };
}

/** The program the runtime runs from the session PATH. */
const binary = 'claude';

/** The Claude Code runtime on edgard's host: `claude` from the session PATH, the host's guard hook, version probe and session processes; credentials stay with the host's model proxy. */
export const claudeCodeAdapter: RuntimeAdapter = defineRuntime({
  name: 'claude-code',
  capabilities: claudeCodeCapabilities,
  binary,
  minimumVersion,
  providers: [anthropic],
  create: (host) =>
    ok(
      claudeCodeRuntime({
        binary,
        guardCommand: host.guardCommand,
        toolsCommand: host.toolsCommand,
        version: async () => {
          const found = await host.binaryVersion(binary);
          return found.ok ? found.value : null;
        },
        processes: host.processes,
      }),
    ),
});
