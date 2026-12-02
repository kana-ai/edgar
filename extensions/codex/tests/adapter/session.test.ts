import { afterAll, describe, expect, test } from 'bun:test';
import { agentName, ok, runId, sessionId, stepId, type SessionId } from '@edgar/core';
import {
  buildPrefix,
  runtimeOf,
  startGuard,
  type ProcessHandle,
  type RuntimeHost,
  type SessionSpec,
} from '@edgar/runtime';
import { conformance, createdOn, fakeHost } from '@edgar/runtime/conformance';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  codexAdapter,
  codexArgv,
  codexRuntime,
  type CodexOptions,
} from '../../src/adapter/session';
import { minimumVersion } from '../../src/adapter/mapping';
import { codex } from '../../src/index';

const guardSocket = join(tmpdir(), `cx-${crypto.randomUUID().slice(0, 8)}.sock`);
const guard = startGuard({
  socket: guardSocket,
  policy: { version: 1, rules: [] },
  ask: () => Promise.resolve({ decision: 'deny', clearedBy: 'reviewer' }),
  record: () => undefined,
  askTimeoutMilliseconds: 100,
});
afterAll(async () => {
  await (guard.ok ? guard.value[Symbol.asyncDispose]() : Promise.resolve());
});
const recorded = (
  await readFile(new URL('../fixtures/streams/exec.captured.jsonl', import.meta.url), 'utf8')
)
  .trim()
  .split('\n');

/**
 * Builds a process that replays the recorded stream.
 * @returns The process.
 */
function replay(): ProcessHandle {
  return {
    lines: (async function* () {
      for (const line of recorded) {
        await Bun.sleep(1);
        yield line;
      }
    })(),
    stderr: Promise.resolve(''),
    exited: Promise.resolve(0),
    kill: () => Promise.resolve(),
  };
}

/**
 * Builds a reviewer session spec.
 * @param socket The guard socket.
 * @returns The spec.
 */
function specFor(socket: string): SessionSpec {
  return {
    sessionId: sessionId.parse(crypto.randomUUID()),
    runId: runId.parse(crypto.randomUUID()),
    stepId: stepId.parse(crypto.randomUUID()),
    parent: null,
    agent: {
      name: agentName.parse('reviewer'),
      model: 'gpt-5.5',
      definitionSha256: '0'.repeat(64),
    },
    access: 'read-only',
    prefix: buildPrefix({ instructions: 'Review.', skills: [], tools: [], facts: {} }),
    tools: ['shell.readonly'],
    policy: { version: 1, rules: [] },
    slot: '/slot',
    guardSocket: socket,
    budget: { sessionCapMicroUsd: null, runCapMicroUsd: null },
    resume: false,
    deadline: new Date(Date.now() + 60_000),
  };
}

/**
 * Builds the runtime options over the recorded stream.
 * @param killed Where stopped sessions are recorded.
 * @param version The version the binary reports, or null when it is missing.
 * @returns The options.
 */
function optionsFor(
  killed: SessionId[],
  version: string | null = 'codex-cli 0.172.0',
): CodexOptions {
  return {
    binary: 'codex',
    baseUrl: 'http://127.0.0.1:7001/openai/v1',
    version: () => Promise.resolve(version),
    processes: (spec) => ({
      launch: () => ok(replay()),
      stop: () => {
        killed.push(spec.sessionId);
        return Promise.resolve();
      },
    }),
  };
}

describe('the Codex session', () => {
  test('runs with no sandbox of its own, inside the read-only session unit, with no approvals, in the slot', () => {
    const argv = codexArgv(optionsFor([]), specFor(guardSocket), 'Review the diff.');
    expect([...argv.slice(0, 10), argv[argv.indexOf('--cd') + 1]]).toEqual([
      'codex',
      'exec',
      '--json',
      '--sandbox',
      'danger-full-access',
      '--skip-git-repo-check',
      '--model',
      'gpt-5.5',
      '--config',
      'approval_policy="never"',
      '/slot',
    ]);
    expect(argv.at(-1)?.endsWith('\n\nReview the diff.')).toBe(true);
  });

  test('talks to the proxy as its provider over HTTPS only, never a WebSocket', () => {
    const argv = codexArgv(optionsFor([]), specFor(guardSocket), 'Review the diff.');
    const configs = argv.flatMap((word, index) => (argv[index - 1] === '--config' ? [word] : []));
    expect(configs).toEqual([
      'approval_policy="never"',
      'web_search="disabled"',
      'model_provider="edgar"',
      'model_providers.edgar={ name = "edgar", base_url = "http://127.0.0.1:7001/openai/v1", env_key = "OPENAI_API_KEY", wire_api = "responses", supports_websockets = false }',
    ]);
  });

  test('passes the agent effort as model_reasoning_effort, and none when the agent sets none', () => {
    const spec = specFor(guardSocket);
    const configs = (argv: readonly string[]): readonly string[] =>
      argv.filter((word) => word.startsWith('model_reasoning_effort='));
    const set = codexArgv(
      optionsFor([]),
      { ...spec, agent: { ...spec.agent, effort: 'max' } },
      'Review the diff.',
    );
    expect([configs(set), configs(codexArgv(optionsFor([]), spec, 'Review the diff.'))]).toEqual([
      ['model_reasoning_effort="max"'],
      [],
    ]);
  });

  test.each([
    ['read-write', 'codex-cli 0.172.0', 'error_runtime_read_only'],
    ['read-only', null, 'error_runtime_binary_missing'],
    ['read-only', 'codex-cli 0.100.0', 'error_runtime_version_unsupported'],
  ] as const)('refuses a %s session when the binary reports %p', async (access, version, code) => {
    const runtime = codexRuntime(optionsFor([], version));
    expect(
      await runtime.start({ ...specFor(guardSocket), access }, AbortSignal.timeout(1_000)),
    ).toMatchObject({ ok: false, error: { code } });
  });
});

test('the extension provides a defined runtime built on the host: codex, its version probe, its processes and its OpenAI proxy', async () => {
  const commands: (readonly string[])[] = [];
  const probed: string[] = [];
  const host: RuntimeHost = {
    ...fakeHost,
    processes: () => ({
      launch: (command) => {
        commands.push(command);
        return ok(replay());
      },
      stop: () => Promise.resolve(),
    }),
    binaryVersion: (binary) => {
      probed.push(binary);
      return Promise.resolve(ok('codex-cli 0.172.0'));
    },
  };
  expect(runtimeOf(codex().runtime)).toEqual({ ok: true, value: codexAdapter });
  const started = await createdOn(codexAdapter, host).start(
    specFor(guardSocket),
    AbortSignal.timeout(1_000),
  );
  await using handle = started.ok ? started.value : undefined;
  await Array.fromAsync(
    handle?.turn({ message: 'Review.', context: '' }, AbortSignal.timeout(2_000)) ?? [],
  );
  const argv = commands[0] ?? [];
  const provider = argv.find((word) => word.startsWith('model_providers.edgar=')) ?? '';
  expect([
    probed,
    argv[0],
    provider.includes('base_url = "http://127.0.0.1:7001/openai/v1"'),
  ]).toEqual([['codex'], 'codex', true]);
});

test('the Codex session refuses to resume, before anything runs', async () => {
  const killed: SessionId[] = [];
  const runtime = codexRuntime(optionsFor(killed));
  expect(
    await runtime.start({ ...specFor(guardSocket), resume: true }, AbortSignal.timeout(1_000)),
  ).toMatchObject({
    ok: false,
    error: { code: 'error_runtime_resume_unsupported', progress: 'not_sent' },
  });
});

conformance('codex', () => {
  const killed: SessionId[] = [];
  return {
    runtime: codexRuntime(optionsFor(killed)),
    spec: specFor,
    input: { message: 'Review.', context: '' },
    killed: () => killed,
  };
});

test('tells the doctor the oldest version of its program it supports', () => {
  expect(codexAdapter.minimumVersion).toBe(minimumVersion);
});

describe('codexAdapter sessions', () => {
  test("keep Codex's home in the unit's private folder, and leave AGENTS.md to Codex", () => {
    expect([codexAdapter.environment, codexAdapter.capabilities.guidance]).toEqual([
      { CODEX_HOME: '/var/tmp' },
      ['AGENTS.md'],
    ]);
  });
});

describe('codexAdapter providers', () => {
  test('calls models through the openai provider only', () => {
    expect(codexAdapter.providers?.map((provider) => provider.id)).toEqual(['openai']);
  });
});
