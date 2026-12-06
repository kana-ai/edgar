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
  claudeCodeAdapter,
  claudeCodeArgv,
  claudeCodeRuntime,
  type ClaudeCodeOptions,
} from '../../src/adapter/session';
import { minimumVersion } from '../../src/adapter/mapping';
import { claudeCode, shellToolOf } from '../../src/index';

const guardSocket = join(tmpdir(), `cc-${crypto.randomUUID().slice(0, 8)}.sock`);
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
  await readFile(new URL('../fixtures/streams/tool.captured.jsonl', import.meta.url), 'utf8')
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
 * Builds a session spec.
 * @param guardSocket The guard socket.
 * @returns The spec.
 */
function specFor(guardSocket: string): SessionSpec {
  return {
    sessionId: sessionId.parse('00000000-0000-4000-8000-000000000001'),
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
    tools: ['fs.read', 'fs.edit', 'shell'],
    policy: { version: 1, rules: [] },
    slot: '/slot',
    guardSocket,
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
  version: string | null = '2.1.332 (Claude Code)',
): ClaudeCodeOptions {
  return {
    binary: 'claude',
    guardCommand: (socket) => ['edgar', 'guard', '--socket', socket],
    toolsCommand: (socket) => ['edgar', 'tools', '--socket', socket],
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

describe('the Claude Code session', () => {
  test('names Bash after the shell the agent holds, so a read-only bouncer keeps its scratch shell', () => {
    const spec = specFor('/run/edgar/guard.sock');
    expect(shellToolOf(spec)).toBe('shell');
    const reading = {
      ...spec,
      access: 'read-only' as const,
      tools: ['fs.read', 'shell.readonly'] as const,
    };
    expect(shellToolOf({ ...reading, tools: [...reading.tools] })).toBe('shell.readonly');
    expect(shellToolOf({ ...reading, tools: ['fs.read', 'fs.search', 'shell.scratch'] })).toBe(
      'shell.scratch',
    );
  });

  test('runs with permission mode default, only its tools, no settings or MCP, and a blocking guard hook', () => {
    const argv = claudeCodeArgv(optionsFor([]), specFor("/run/edgar/it's.sock"), true, 'Fix it.');
    const value = (flag: string): string | undefined => argv[argv.indexOf(flag) + 1];
    expect([
      value('--permission-mode'),
      value('--tools'),
      value('--setting-sources'),
      value('--session-id'),
    ]).toEqual([
      'default',
      'Bash,Edit,MultiEdit,NotebookEdit,Read,Write',
      '',
      '00000000-0000-4000-8000-000000000001',
    ]);
    expect(argv).toContain('--strict-mcp-config');
    expect(argv).not.toContain('--allowedTools');
    expect(JSON.parse(value('--settings') ?? '{}')).toEqual({
      hooks: {
        PreToolUse: [
          {
            matcher: '*',
            onFailure: 'block',
            hooks: [
              {
                type: 'command',
                command: "'edgar' 'guard' '--socket' '/run/edgar/it'\\''s.sock' '--shell' 'shell'",
                timeout: 150,
              },
            ],
          },
        ],
        PermissionRequest: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'command',
                command:
                  "'edgar' 'guard' '--socket' '/run/edgar/it'\\''s.sock' '--shell' 'shell' '--checkout' '/slot'",
                timeout: 150,
              },
            ],
          },
        ],
      },
    });
    expect(argv.slice(-2)).toEqual(['--', 'Fix it.']);
  });

  test('answers no permission request for a session without a checkout', () => {
    const argv = claudeCodeArgv(optionsFor([]), { ...specFor('/s.sock'), slot: null }, true, 'Go.');
    const settings: unknown = JSON.parse(argv[argv.indexOf('--settings') + 1] ?? '{}');
    expect(settings).toMatchObject({ hooks: { PreToolUse: [{ matcher: '*' }] } });
    expect(settings).not.toHaveProperty('hooks.PermissionRequest');
  });

  test('sets the Bash output cap in the session settings only when the spec carries one', () => {
    const settingsOf = (spec: SessionSpec): unknown => {
      const argv = claudeCodeArgv(optionsFor([]), spec, true, 'Go.');
      return JSON.parse(argv[argv.indexOf('--settings') + 1] ?? '{}');
    };
    expect(settingsOf({ ...specFor('/s.sock'), toolOutputCap: 20_000 })).toMatchObject({
      env: { BASH_MAX_OUTPUT_LENGTH: '20000' },
    });
    expect(settingsOf(specFor('/s.sock'))).not.toHaveProperty('env');
  });

  test('sets the Bash output cap for a read-only session with a scratch shell, whose shell calls the guard admits as shell.scratch', () => {
    const spec: SessionSpec = {
      ...specFor('/s.sock'),
      access: 'read-only',
      tools: ['fs.read', 'fs.search', 'shell.scratch'],
      toolOutputCap: 15_000,
    };
    const argv = claudeCodeArgv(optionsFor([]), spec, false, 'Go.');
    const settings: unknown = JSON.parse(argv[argv.indexOf('--settings') + 1] ?? '{}');
    expect(settings).toMatchObject({ env: { BASH_MAX_OUTPUT_LENGTH: '15000' } });
    expect(JSON.stringify(settings)).toContain("'--shell' 'shell.scratch'");
    expect(argv[argv.indexOf('--tools') + 1]).toBe('Bash,Glob,Grep,Read');
  });

  test("appends the prefix to Claude Code's own system prompt and never replaces it", () => {
    const spec = specFor('/s.sock');
    const argv = claudeCodeArgv(optionsFor([]), spec, true, 'Go.');
    expect(argv).not.toContain('--system-prompt');
    expect(argv[argv.indexOf('--append-system-prompt') + 1]).toBe(
      new TextDecoder().decode(spec.prefix.bytes),
    );
  });

  test('passes the agent effort as --effort, and no flag when the agent sets none', () => {
    const spec = specFor('/s.sock');
    const set = claudeCodeArgv(
      optionsFor([]),
      { ...spec, agent: { ...spec.agent, effort: 'xhigh' } },
      true,
      'Go.',
    );
    const unset = claudeCodeArgv(optionsFor([]), spec, true, 'Go.');
    expect([set[set.indexOf('--effort') + 1], unset.includes('--effort')]).toEqual([
      'xhigh',
      false,
    ]);
  });

  test('serves the tools a mount offers through the host, as the only MCP server', () => {
    const spec = specFor('/s.sock');
    const holding = claudeCodeArgv(
      optionsFor([]),
      { ...spec, tools: [...spec.tools, 'vendor__look'] },
      true,
      'Go.',
    );
    const configuration: unknown = JSON.parse(holding[holding.indexOf('--mcp-config') + 1] ?? '{}');
    expect(configuration).toEqual({
      mcpServers: {
        edgar: {
          type: 'stdio',
          alwaysLoad: true,
          command: 'edgar',
          args: ['tools', '--socket', '/s.sock'],
        },
      },
    });
    expect(holding).toContain('--strict-mcp-config');
    expect(claudeCodeArgv(optionsFor([]), spec, true, 'Go.')).not.toContain('--mcp-config');
  });

  test('a later turn resumes the session', () => {
    const argv = claudeCodeArgv(optionsFor([]), specFor('/s.sock'), false, 'More.');
    expect([argv.includes('--session-id'), argv[argv.indexOf('--resume') + 1]]).toEqual([
      false,
      '00000000-0000-4000-8000-000000000001',
    ]);
  });

  test('a resumed handle resumes the session on its first turn', async () => {
    const commands: (readonly string[])[] = [];
    const runtime = claudeCodeRuntime({
      ...optionsFor([]),
      processes: () => ({
        launch: (command) => {
          commands.push(command);
          return ok(replay());
        },
        stop: () => Promise.resolve(),
      }),
    });
    const started = await runtime.start(
      { ...specFor(guardSocket), resume: true },
      AbortSignal.timeout(1_000),
    );
    await using handle = started.ok ? started.value : undefined;
    await Array.fromAsync(
      handle?.turn({ message: 'Go on.', context: '' }, AbortSignal.timeout(2_000)) ?? [],
    );
    expect(
      commands.map((argv) => [argv.includes('--session-id'), argv[argv.indexOf('--resume') + 1]]),
    ).toEqual([[false, '00000000-0000-4000-8000-000000000001']]);
  });

  test.each([
    [true, ['stop', 'launch']],
    [false, ['launch']],
  ])(
    'a session with resume %p stops what an earlier worker left running before its first launch',
    async (resume, expected) => {
      const calls: string[] = [];
      const runtime = claudeCodeRuntime({
        ...optionsFor([]),
        processes: () => ({
          launch: () => {
            calls.push('launch');
            return ok(replay());
          },
          stop: () => {
            calls.push('stop');
            return Promise.resolve();
          },
        }),
      });
      const started = await runtime.start(
        { ...specFor(guardSocket), resume },
        AbortSignal.timeout(1_000),
      );
      const handle = started.ok ? started.value : undefined;
      await Array.fromAsync(
        handle?.turn({ message: 'Go on.', context: '' }, AbortSignal.timeout(2_000)) ?? [],
      );
      expect(calls).toEqual(expected);
    },
  );

  test.each([
    [null, 'error_runtime_binary_missing'],
    ['2.0.0 (Claude Code)', 'error_runtime_version_unsupported'],
  ])('refuses to start when the binary reports %p', async (version, code) => {
    const runtime = claudeCodeRuntime(optionsFor([], version));
    expect(await runtime.start(specFor(guardSocket), AbortSignal.timeout(1_000))).toMatchObject({
      ok: false,
      error: { code },
    });
  });
});

test('the extension provides a defined runtime built on the host: claude, its guard hook, its version probe and its processes', async () => {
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
      return Promise.resolve(ok('2.1.332 (Claude Code)'));
    },
  };
  expect(runtimeOf(claudeCode().runtime)).toEqual({ ok: true, value: claudeCodeAdapter });
  const started = await createdOn(claudeCodeAdapter, host).start(
    specFor(guardSocket),
    AbortSignal.timeout(1_000),
  );
  await using handle = started.ok ? started.value : undefined;
  await Array.fromAsync(
    handle?.turn({ message: 'Go.', context: '' }, AbortSignal.timeout(2_000)) ?? [],
  );
  const argv = commands[0] ?? [];
  const hook = `'edgar' 'guard' '--socket' '${guardSocket}' '--shell' 'shell'`;
  expect([probed, argv[0], argv[argv.indexOf('--settings') + 1]?.includes(hook)]).toEqual([
    ['claude'],
    'claude',
    true,
  ]);
});

conformance('claude-code', () => {
  const killed: SessionId[] = [];
  return {
    runtime: claudeCodeRuntime(optionsFor(killed)),
    spec: specFor,
    input: { message: 'Read note.txt.', context: '' },
    killed: () => killed,
  };
});

test('tells the doctor the oldest version of its program it supports', () => {
  expect(claudeCodeAdapter.minimumVersion).toBe(minimumVersion);
});

describe('claudeCodeAdapter providers', () => {
  test('calls models through the anthropic provider only', () => {
    expect(claudeCodeAdapter.providers?.map((provider) => provider.id)).toEqual(['anthropic']);
  });
});
