import {
  query,
  type Options,
  type SpawnedProcess,
  type SpawnOptions,
} from '@anthropic-ai/claude-agent-sdk';
import {
  describeThrown,
  err,
  fromPromise,
  ok,
  problem,
  type Problem,
  type Result,
} from '@edgar/core';
import { anthropic } from '@edgar/extension-anthropic';
import {
  claudeCodeFailure,
  claudeToolsFor,
  readClaudeMessage,
  shellToolOf,
  toolServersFor,
} from '@edgar/extension-claude-code';
import {
  guardReachable,
  errors,
  guardUnreachable,
  defineRuntime,
  sandboxRefused,
  stopped,
  turnText,
  type Runtime,
  type RuntimeAdapter,
  type RuntimeEvent,
  type SessionPipe,
  type SessionSpec,
  type TurnInput,
} from '@edgar/runtime';
import { guardHook, guardPermission } from './guard';
import { pipeProcess } from './pipe';

/** The SDK's `query`, as the adapter calls it; the real one is passed in by edgard. */
export type Query = (parameters: {
  readonly prompt: string;
  readonly options: Options;
}) => AsyncIterable<unknown>;

/** How the Claude Agent SDK runtime is wired: the CLI the SDK starts runs as a piped process in the session's unit, never on the host, with the session environment only. */
export interface ClaudeSdkOptions {
  readonly query: Query;
  readonly executable: string;
  readonly askTimeoutMilliseconds: number;
  readonly toolsCommand: (socket: string) => readonly string[];
  readonly spawn: (spec: SessionSpec, command: readonly string[]) => Result<SessionPipe, Problem>;
  readonly stop: (spec: SessionSpec) => Promise<void>;
}

/** What the Claude Agent SDK runtime can do. */
const claudeSdkCapabilities = {
  resume: true,
  preToolHook: true,
  osSandboxOnly: false,
  mountedTools: true,
};

/** How long the guard client waits for an answer: past the guard's 120 s wait for a reviewer or a person, inside the hook's own timeout. */
const askTimeoutMilliseconds = 130_000;

/** How long the hook may run: longer than the guard's 120 s wait for a reviewer or a person. */
const hookTimeoutSeconds = 150;

/**
 * Builds the SDK's process spawner: the command the SDK asks for runs as a piped process in the session's unit; the SDK's environment is dropped, as the host gives the unit the session environment only.
 * @param options The runtime options.
 * @param spec The session.
 * @returns The spawner; it throws, failing the SDK query, only when the host cannot start the process.
 */
function pipeSpawner(
  options: ClaudeSdkOptions,
  spec: SessionSpec,
): (spawned: SpawnOptions) => SpawnedProcess {
  return (spawned) => {
    const pipe = options.spawn(spec, [spawned.command, ...spawned.args]);
    if (!pipe.ok) throw new Error(pipe.error.message);
    return pipeProcess(pipe.value);
  };
}

/**
 * Builds the SDK options of one turn: the CLI piped from the session's unit, no user, project or local settings or MCP, so a repository's own hooks, settings and CLAUDE.md never load, Claude Code's preset system prompt with the prefix appended, permission mode default, only the session's tools with none pre-allowed, both the permission callback and a blocking PreToolUse hook on the guard, and the SDK's `effort` only when the agent sets one.
 * @param options The runtime options.
 * @param spec The session.
 * @param first Whether this is the session's first turn.
 * @param abortController Stops the SDK's process.
 * @returns The SDK options.
 */
export function sdkOptions(
  options: ClaudeSdkOptions,
  spec: SessionSpec,
  first: boolean,
  abortController: AbortController,
): Options {
  const target = {
    socket: spec.guardSocket,
    shellTool: shellToolOf(spec),
    timeoutMilliseconds: options.askTimeoutMilliseconds,
    checkout: spec.slot,
  };
  return {
    model: spec.agent.model,
    ...(spec.agent.effort === undefined ? {} : { effort: spec.agent.effort }),
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: new TextDecoder().decode(spec.prefix.bytes),
    },
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: toolServersFor(spec.tools, options.toolsCommand(spec.guardSocket)),
    permissionMode: 'default',
    tools: [...claudeToolsFor(spec.tools)],
    canUseTool: guardPermission(target),
    hooks: {
      PreToolUse: [
        {
          matcher: '*',
          hooks: [guardHook(target)],
          timeout: hookTimeoutSeconds,
          onFailure: 'block',
        },
      ],
    },
    spawnClaudeCodeProcess: pipeSpawner(options, spec),
    pathToClaudeCodeExecutable: options.executable,
    abortController,
    ...(spec.slot === null ? {} : { cwd: spec.slot }),
    ...(first ? { sessionId: spec.sessionId } : { resume: spec.sessionId }),
  };
}

/**
 * Plays one SDK turn; the SDK throws after an error result, so reading stops at the first result.
 * @param start Starts the SDK query; never called for a turn cancelled before it began.
 * @param shellTool The Edgar shell tool the session holds.
 * @param signal Cancels the turn.
 * @returns The events; exactly one `turn.ended`, last.
 */
export async function* sdkTurn(
  start: () => AsyncIterable<unknown>,
  shellTool: string,
  signal: AbortSignal,
): AsyncGenerator<RuntimeEvent> {
  if (signal.aborted) {
    yield { type: 'turn.ended', outcome: 'cancelled' };
    return;
  }
  const iterator = start()[Symbol.asyncIterator]();
  const cancelled = stopped(signal);
  for (;;) {
    const next = signal.aborted
      ? 'stopped'
      : await Promise.race([fromPromise(() => iterator.next(), describeThrown), cancelled]);
    if (next === 'stopped' || signal.aborted) {
      yield { type: 'turn.ended', outcome: 'cancelled' };
      return;
    }
    if (!next.ok || next.value.done === true) {
      yield {
        type: 'turn.ended',
        outcome: 'failed',
        failure: claudeCodeFailure(next.ok ? 'the SDK ended without a result' : next.error),
      };
      return;
    }
    const read = readClaudeMessage(next.value.value, shellTool);
    yield* read.events;
    if (read.ended !== null) {
      yield { type: 'turn.ended', ...read.ended };
      return;
    }
  }
}

/**
 * Builds the Claude Agent SDK runtime; a session with no slot is refused, and disposal kills the session's unit.
 * @param options How it is wired.
 * @returns The runtime.
 */
export function claudeSdkRuntime(options: ClaudeSdkOptions): Runtime {
  return {
    name: 'claude-sdk',
    capabilities: claudeSdkCapabilities,
    start: async (spec) => {
      if (spec.slot === null)
        return err(
          sandboxRefused(
            'claude-sdk',
            problem(errors, 'error_sandbox_invalid', {
              reason: 'the session has no slot',
              field: 'slot',
            }),
          ),
        );
      if (!(await guardReachable(spec.guardSocket)))
        return err(guardUnreachable('claude-sdk', spec.sessionId, spec.guardSocket));
      const session = new AbortController();
      let first = !spec.resume;
      const turn = (input: TurnInput, signal: AbortSignal): AsyncIterable<RuntimeEvent> => {
        const controller = new AbortController();
        const both = AbortSignal.any([signal, session.signal]);
        both.addEventListener('abort', () => controller.abort(), { once: true });
        const start = (): AsyncIterable<unknown> => {
          const messages = options.query({
            prompt: turnText(input),
            options: sdkOptions(options, spec, first, controller),
          });
          first = false;
          return messages;
        };
        return sdkTurn(start, shellToolOf(spec), both);
      };
      return ok({
        id: spec.sessionId,
        turn,
        [Symbol.asyncDispose]: async () => {
          session.abort();
          await options.stop(spec);
        },
      });
    },
  };
}

/** The program the runtime runs from the session PATH. */
const binary = 'claude';

/** The Claude Agent SDK runtime on edgard's host: the SDK's own query, `claude` from the session PATH, and the host's piped processes; credentials stay with the host's model proxy. */
export const claudeSdkAdapter: RuntimeAdapter = defineRuntime({
  name: 'claude-sdk',
  capabilities: claudeSdkCapabilities,
  binary,
  providers: [anthropic],
  create: (host) =>
    ok(
      claudeSdkRuntime({
        query,
        executable: binary,
        askTimeoutMilliseconds,
        toolsCommand: host.toolsCommand,
        spawn: host.spawn,
        stop: (spec) => host.processes(spec).stop(),
      }),
    ),
});
