import { err, ok } from '@edgar/core';
import { openai } from '@edgar/extension-openai';
import {
  binaryMissing,
  checkVersion,
  defineRuntime,
  guardReachable,
  guardUnreachable,
  launchTurn,
  readOnlyOnly,
  resumeUnsupported,
  turnText,
  type Runtime,
  type RuntimeAdapter,
  type SessionProcesses,
  type SessionSpec,
} from '@edgar/runtime';
import { readCodexLine } from './events';
import { codexFailure, minimumVersion } from './mapping';

/** How the Codex runtime is wired. */
export interface CodexOptions {
  readonly binary: string;
  readonly baseUrl: string;
  readonly version: () => Promise<string | null>;
  readonly processes: (spec: SessionSpec) => SessionProcesses;
}

/** What the Codex runtime can do: no pre-tool hook and no resume, so read-only sessions behind the OS sandbox. */
const codexCapabilities = {
  resume: false,
  preToolHook: false,
  osSandboxOnly: true,
  guidance: ['AGENTS.md'],
};

/**
 * Builds the argv of one turn: the prefix goes ahead of the message, never in Codex's `instructions`, so Codex keeps its own system prompt and reads the AGENTS.md of its working folder itself, which is why edgard adds only a repository's CLAUDE.md to a Codex session; no sandbox of Codex's own, since the session unit is the sandbox (the checkout read-only, no network but the model proxy) and Codex's sandbox cannot start inside it, as the unit hides the kernel settings it reads; no approvals, its hosted web search off (the proxy refuses hosted tools), the model egress proxy as its provider over HTTPS only, since the proxy refuses WebSocket upgrades, the agent's effort as `model_reasoning_effort` when it sets one (Codex takes the same five levels), and the prefix ahead of the message.
 * @param options The runtime options.
 * @param spec The session.
 * @param message The turn's message.
 * @returns The command.
 */
export function codexArgv(
  options: CodexOptions,
  spec: SessionSpec,
  message: string,
): readonly string[] {
  return [
    options.binary,
    'exec',
    '--json',
    '--sandbox',
    'danger-full-access',
    '--skip-git-repo-check',
    '--model',
    spec.agent.model,
    '--config',
    'approval_policy="never"',
    '--config',
    'web_search="disabled"',
    '--config',
    'model_provider="edgar"',
    '--config',
    `model_providers.edgar={ name = "edgar", base_url = ${JSON.stringify(options.baseUrl)}, env_key = "OPENAI_API_KEY", wire_api = "responses", supports_websockets = false }`,
    ...(spec.agent.effort === undefined
      ? []
      : ['--config', `model_reasoning_effort="${spec.agent.effort}"`]),
    ...(spec.slot === null ? [] : ['--cd', spec.slot]),
    '--',
    `${new TextDecoder().decode(spec.prefix.bytes)}\n\n${message}`,
  ];
}

/**
 * Builds the Codex runtime: with no pre-tool hook it relies on the OS sandbox alone, so it runs read-only sessions only, such as reviewers; it refuses to resume, as `codex exec resume` needs Codex's own thread id, which the port does not carry.
 * @param options How it is wired.
 * @returns The runtime.
 */
export function codexRuntime(options: CodexOptions): Runtime {
  return {
    name: 'codex',
    capabilities: codexCapabilities,
    start: async (spec) => {
      if (spec.access !== 'read-only') return err(readOnlyOnly('codex', spec.agent.name));
      if (spec.resume) return err(resumeUnsupported('codex', spec.sessionId));
      if (!(await guardReachable(spec.guardSocket)))
        return err(guardUnreachable('codex', spec.sessionId, spec.guardSocket));
      const version = await options.version();
      if (version === null) return err(binaryMissing('codex', options.binary, undefined));
      const supported = checkVersion('codex', options.binary, version, minimumVersion);
      if (!supported.ok) return supported;
      const processes = options.processes(spec);
      return ok({
        id: spec.sessionId,
        turn: (input, signal) =>
          launchTurn(
            processes,
            codexArgv(options, spec, turnText(input)),
            readCodexLine,
            codexFailure,
            signal,
          ),
        [Symbol.asyncDispose]: processes.stop,
      });
    },
  };
}

/** The program the runtime runs from the session PATH. */
const binary = 'codex';

/** Codex's home: the unit's private /var/tmp, since sessions of one run share the slot home as different agent users, and Codex changes the mode of state files it finds there, which only their owner may. */
const codexHome = '/var/tmp';

/** The Codex runtime on edgard's host: `codex` from the session PATH, the host's version probe and session processes, and the host's OpenAI proxy as its provider; credentials stay with the proxy. */
export const codexAdapter: RuntimeAdapter = defineRuntime({
  name: 'codex',
  capabilities: codexCapabilities,
  binary,
  minimumVersion,
  providers: [openai],
  environment: { CODEX_HOME: codexHome },
  create: (host) =>
    ok(
      codexRuntime({
        binary,
        baseUrl: host.proxyBaseUrl(openai),
        version: async () => {
          const found = await host.binaryVersion(binary);
          return found.ok ? found.value : null;
        },
        processes: host.processes,
      }),
    ),
});
