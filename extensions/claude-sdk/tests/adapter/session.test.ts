import { afterAll, describe, expect, test } from 'bun:test';
import { agentName, err, ok, problem, runId, sessionId, stepId } from '@edgar/core';
import {
  buildPrefix,
  errors,
  runtimeOf,
  startGuard,
  type RuntimeEvent,
  type RuntimeHost,
  type SessionPipe,
  type SessionSpec,
} from '@edgar/runtime';
import { conformance, createdOn, fakeHost } from '@edgar/runtime/conformance';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  claudeSdkAdapter,
  claudeSdkRuntime,
  sdkOptions,
  sdkTurn,
  type ClaudeSdkOptions,
  type Query,
} from '../../src/adapter/session';
import { claudeSdk } from '../../src/index';

const guardSocket = join(tmpdir(), `sdk-${crypto.randomUUID().slice(0, 8)}.sock`);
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
const fixture = (name: string): Promise<string> =>
  readFile(new URL(`../fixtures/streams/${name}`, import.meta.url), 'utf8');
const parse = (text: string): readonly unknown[] =>
  text
    .trim()
    .split('\n')
    .map((line): unknown => JSON.parse(line));
const messages = parse(await fixture('tool.captured.jsonl'));
const refused = parse(await fixture('auth.captured.jsonl'));
const thrown = (await fixture('auth.captured.thrown.txt')).trim();

/**
 * Builds a fake SDK query that plays captured messages, then throws the captured error the SDK throws after an error result.
 * @param played The messages.
 * @returns The query.
 */
function fakeQuery(played: readonly unknown[]): Query {
  return () =>
    (async function* () {
      for (const message of played) {
        await Bun.sleep(1);
        yield message;
      }
      throw new Error(thrown);
    })();
}

/**
 * Collects a turn.
 * @param events The turn.
 * @returns The events.
 */
async function collect(events: AsyncIterable<RuntimeEvent>): Promise<RuntimeEvent[]> {
  const seen: RuntimeEvent[] = [];
  for await (const event of events) seen.push(event);
  return seen;
}

/**
 * Builds a session spec.
 * @param guardSocket The guard socket.
 * @returns The spec.
 */
function specFor(guardSocket: string): SessionSpec {
  return {
    sessionId: sessionId.parse(crypto.randomUUID()),
    runId: runId.parse(crypto.randomUUID()),
    stepId: stepId.parse(crypto.randomUUID()),
    parent: null,
    agent: {
      name: agentName.parse('builder'),
      model: 'claude-sonnet-5-5',
      definitionSha256: '0'.repeat(64),
    },
    access: 'read-write',
    prefix: buildPrefix({ instructions: 'Build.', skills: [], tools: [], facts: {} }),
    tools: ['fs.read', 'shell'],
    policy: { version: 1, rules: [] },
    slot: '/slot',
    guardSocket,
    budget: { sessionCapMicroUsd: null, runCapMicroUsd: null },
    resume: false,
    deadline: new Date(Date.now() + 60_000),
  };
}

/**
 * Builds a session pipe that writes one line, exits with code 3 and records kills.
 * @param killed Where killed session ids go.
 * @param spec The session.
 * @returns The pipe.
 */
function fakePipe(killed: string[], spec: SessionSpec): SessionPipe {
  return {
    stdin: new WritableStream(),
    stdout: new ReadableStream({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode('line\n'));
        controller.close();
      },
    }),
    exited: Promise.resolve(3),
    kill: () => {
      killed.push(spec.sessionId);
      return Promise.resolve();
    },
  };
}

/**
 * Builds runtime options over fakes that record the commands spawned and the sessions stopped.
 * @param spawned Where spawned commands go.
 * @param stopped Where stopped session ids go.
 * @returns The options.
 */
function optionsWith(
  spawned: (readonly string[])[] = [],
  stopped: string[] = [],
): ClaudeSdkOptions {
  return {
    query: fakeQuery(messages),
    executable: '/usr/local/bin/claude',
    askTimeoutMilliseconds: 1_000,
    toolsCommand: (socket) => ['edgar', 'tools', '--socket', socket],
    spawn: (spec, command) => {
      spawned.push(command);
      return ok(fakePipe([], spec));
    },
    stop: (spec) => {
      stopped.push(spec.sessionId);
      return Promise.resolve();
    },
  };
}

const options = optionsWith();

describe('the Claude Agent SDK session', () => {
  test("appends the prefix to Claude Code's preset system prompt and never replaces it", () => {
    const spec = specFor('/s.sock');
    expect(sdkOptions(options, spec, true, new AbortController()).systemPrompt).toEqual({
      type: 'preset',
      preset: 'claude_code',
      append: new TextDecoder().decode(spec.prefix.bytes),
    });
  });

  test('loads no settings, keeps permission mode default, only its tools, and puts both callbacks on the guard', () => {
    const built = sdkOptions(options, specFor('/s.sock'), true, new AbortController());
    expect([
      built.settingSources,
      built.permissionMode,
      built.strictMcpConfig,
      built.tools,
      built.allowedTools,
      built.cwd,
      typeof built.canUseTool,
      built.hooks?.PreToolUse?.[0]?.onFailure,
      built.hooks?.PreToolUse?.[0]?.timeout,
    ]).toEqual([
      [],
      'default',
      true,
      ['Bash', 'Read'],
      undefined,
      '/slot',
      'function',
      'block',
      150,
    ]);
    expect(
      sdkOptions(options, specFor('/s.sock'), false, new AbortController()).resume,
    ).toBeString();
  });

  test('serves the tools a mount offers through the host, as the only MCP server', () => {
    const spec = specFor('/s.sock');
    const holding = { ...spec, tools: [...spec.tools, 'vendor__look'] };
    expect(sdkOptions(options, holding, true, new AbortController()).mcpServers).toEqual({
      edgar: {
        type: 'stdio',
        alwaysLoad: true,
        command: 'edgar',
        args: ['tools', '--socket', '/s.sock'],
      },
    });
    expect(sdkOptions(options, spec, true, new AbortController()).mcpServers).toEqual({});
  });

  test("passes the agent effort as the SDK's effort, and none when the agent sets none", () => {
    const spec = specFor('/s.sock');
    const set = sdkOptions(
      options,
      { ...spec, agent: { ...spec.agent, effort: 'max' } },
      true,
      new AbortController(),
    );
    const unset = sdkOptions(options, spec, true, new AbortController());
    expect([set.effort, 'effort' in unset]).toEqual(['max', false]);
  });

  test('starts the CLI the SDK asks for as a piped process in the session unit, dropping the SDK environment', async () => {
    const spawned: (readonly string[])[] = [];
    const built = sdkOptions(optionsWith(spawned), specFor('/s.sock'), true, new AbortController());
    const process = built.spawnClaudeCodeProcess?.({
      command: '/usr/local/bin/claude',
      args: ['--output-format', 'stream-json'],
      env: { ANTHROPIC_API_KEY: 'sk-ant-value', UNSET: undefined },
      signal: AbortSignal.timeout(1_000),
    });
    const exited = new Promise((resolve) => {
      process?.once('exit', resolve);
    });
    expect([spawned, await exited]).toEqual([
      [['/usr/local/bin/claude', '--output-format', 'stream-json']],
      3,
    ]);
  });

  test('fails the SDK query when the host cannot start the process', () => {
    const built = sdkOptions(
      {
        ...optionsWith(),
        spawn: () =>
          err(problem(errors, 'error_sandbox_invalid', { reason: 'no unit', field: 'slot' })),
      },
      specFor('/s.sock'),
      true,
      new AbortController(),
    );
    expect(() =>
      built.spawnClaudeCodeProcess?.({
        command: 'claude',
        args: [],
        env: {},
        signal: AbortSignal.timeout(1_000),
      }),
    ).toThrow();
  });

  test('the extension provides a defined runtime whose disposal stops the unit through the host', async () => {
    const stopped: string[] = [];
    const host: RuntimeHost = {
      ...fakeHost,
      processes: (spec) => ({
        ...fakeHost.processes(spec),
        stop: () => {
          stopped.push(spec.sessionId);
          return Promise.resolve();
        },
      }),
    };
    expect(runtimeOf(claudeSdk().runtime)).toEqual({ ok: true, value: claudeSdkAdapter });
    const spec = specFor(guardSocket);
    const started = await createdOn(claudeSdkAdapter, host).start(spec, AbortSignal.timeout(1_000));
    await (started.ok ? started.value[Symbol.asyncDispose]() : Promise.resolve());
    expect([started.ok, stopped]).toEqual([true, [spec.sessionId]]);
  });

  test('a resumed handle passes the resume option on its first turn', async () => {
    const seen: Options[] = [];
    const runtime = claudeSdkRuntime({
      ...optionsWith(),
      query: (parameters) => {
        seen.push(parameters.options);
        return fakeQuery(messages)(parameters);
      },
    });
    const spec = { ...specFor(guardSocket), resume: true };
    const started = await runtime.start(spec, AbortSignal.timeout(1_000));
    await using handle = started.ok ? started.value : undefined;
    await Array.fromAsync(
      handle?.turn({ message: 'go', context: '' }, AbortSignal.timeout(2_000)) ?? [],
    );
    expect(seen.map((built) => [built.resume, built.sessionId])).toEqual([
      [spec.sessionId, undefined],
    ]);
  });

  test('refuses a session with no slot, before anything runs', async () => {
    const spawned: (readonly string[])[] = [];
    const runtime = claudeSdkRuntime(optionsWith(spawned));
    expect(
      await runtime.start({ ...specFor('/s.sock'), slot: null }, AbortSignal.timeout(1_000)),
    ).toMatchObject({
      ok: false,
      error: { code: 'error_sandbox_invalid', progress: 'not_sent' },
    });
    expect(spawned).toEqual([]);
  });

  test('stops reading at the result, so the throw after it never surfaces', async () => {
    const events = await collect(
      sdkTurn(
        () => fakeQuery(messages)({ prompt: 'go', options: {} }),
        'shell',
        AbortSignal.timeout(2_000),
      ),
    );
    expect(events.map((event) => event.type)).toEqual([
      'tool.requested',
      'tool.result',
      'model.text',
      'turn.ended',
    ]);
    expect(events[0]).toMatchObject({ type: 'tool.requested', summary: '/work/note.txt' });
    expect(events.at(-1)).toEqual({ type: 'turn.ended', outcome: 'completed' });
  });

  test.each([
    ['the captured error result', refused],
    ['the captured throw with no result', []],
  ] as const)('maps %s to unauthenticated', async (_name, played) => {
    const events = await collect(
      sdkTurn(
        () => fakeQuery(played)({ prompt: 'go', options: {} }),
        'shell',
        AbortSignal.timeout(2_000),
      ),
    );
    expect(events.at(-1)).toMatchObject({
      type: 'turn.ended',
      outcome: 'failed',
      failure: { code: 'error_runtime_unauthenticated' },
    });
  });
});

conformance('claude-sdk', () => {
  const stopped: string[] = [];
  return {
    runtime: claudeSdkRuntime(optionsWith([], stopped)),
    spec: specFor,
    input: { message: 'go', context: '' },
    killed: () => stopped.map((id) => sessionId.parse(id)),
  };
});

describe('claudeSdkAdapter providers', () => {
  test('calls models through the anthropic provider only', () => {
    expect(claudeSdkAdapter.providers?.map((provider) => provider.id)).toEqual(['anthropic']);
  });
});
