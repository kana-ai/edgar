import { describe, expect, test } from 'bun:test';
import { anthropic } from '@edgar/extension-anthropic';
import { openai } from '@edgar/extension-openai';
import {
  errors as agentErrors,
  parseAgent,
  resolveModes,
  type AgentDefinition,
  type RunMode,
} from '@edgar/agents';
import {
  defineExtension,
  err,
  microUsd,
  ok,
  problem,
  runId as runIdSchema,
  sessionId as sessionIdSchema,
  skillName,
  stepId as stepIdSchema,
  untrusted,
  type ExtensionMount,
  type LogEntry,
  type LogQuery,
  type LogSource,
  type ProviderError,
  type Result,
} from '@edgar/core';
import type { AgentRequest } from '@edgar/engine';
import {
  decide,
  defineRuntime,
  errors as runtimeErrors,
  proxyHandler,
  type GuardOptions,
  type ProxyOptions,
  runtimeFailure,
  type RuntimeAdapter,
  type RuntimeEvent,
  type RuntimeHost,
  type RuntimeName,
  type SessionHandle,
  type SessionSpec,
  turnText,
} from '@edgar/runtime';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { errors } from '../../src/error';
import type { HostEffects } from '../../src/sessions/host';
import type { PortDependencies, RunAccess } from '../../src/sessions/opening';
import { createAgentPort } from '../../src/sessions/port';
import { startModelProxy } from '../../src/sessions/proxy';

/**
 * Builds a run's access in a built-in mode as the workspace leaves it.
 * @param mode The run's mode.
 * @returns The mode and the tools it allows.
 */
function accessOf(mode: RunMode): RunAccess {
  const modes = resolveModes({});
  if (!modes.ok) throw new Error('the built-in modes did not resolve');
  return { mode, allowed: modes.value[mode] };
}

const runId = runIdSchema.parse('0b9f3c1e-7a4d-4c2b-9e8f-1a2b3c4d5e6f');
const sessionId = sessionIdSchema.parse('5f0e2d1c-3b4a-4968-8776-655443322110');
const signal = new AbortController().signal;
const base = 'a'.repeat(40);
const seenFull = `abc1234${'0'.repeat(33)}`;
const message = await readFile(new URL('../fixtures/message.json', import.meta.url), 'utf8');

/**
 * Parses an agent definition from front matter lines.
 * @param name The agent name.
 * @param lines The other front matter lines.
 * @returns The definition.
 */
function agent(name: string, lines: readonly string[]): AgentDefinition {
  const text = [
    '---',
    `name: ${name}`,
    'description: Works on code.',
    'memory: {}',
    ...lines,
    '---',
    `# ${name}\n`,
  ].join('\n');
  const parsed = parseAgent(`agents/${name}/AGENT.md`, name, text);
  if (!parsed.ok) throw new Error(parsed.error.map((entry) => entry.code).join());
  return parsed.value;
}

const coder = agent('coder', [
  'runtime: claude-code',
  'model: sonnet',
  'tools: [fs.read, fs.edit, shell]',
  'skills: [review]',
]);
const reader = agent('reader', [
  'runtime: claude-code',
  'model: sonnet',
  'tools: [fs.read, shell.readonly]',
]);
const thinker = agent('thinker', [
  'runtime: claude-code',
  'model: opus',
  'effort: max',
  'tools: [fs.read]',
]);
const triage = agent('triage', [
  'runtime: claude-code',
  'model: opus',
  'tools: [fs.read, fs.search, shell]',
]);
const bouncer = agent('bouncer', [
  'runtime: claude-code',
  'model: opus',
  'tools: [fs.read, fs.search, shell.scratch]',
]);
const planner = agent('planner', ['runtime: claude-code', 'model: opus', 'tools: [fs.read]']);
const builtIn = agent('helper', ['runtime: edgar', 'model: sonnet', 'tools: [fs.read]']);
const lonely = agent('lonely', ['runtime: codex', 'model: sonnet']);
const watcher = agent('watcher', [
  'runtime: claude-code',
  'model: opus',
  'tools: [fs.read, logs.read]',
]);
const looker = agent('looker', [
  'runtime: claude-code',
  'model: sonnet',
  'tools: [fs.read, vendor__look]',
]);
const grounded = agent('grounded', [
  'runtime: edgar',
  'model: sonnet',
  'tools: [fs.read, vendor__look]',
]);
const critic = agent('critic', [
  'runtime: claude-code',
  'model: sonnet',
  'fallback_model: haiku',
  'tools: [fs.read]',
]);

/** Everything a test port did, in order. */
interface Trace {
  readonly steps: string[];
  readonly shared: string[];
  readonly specs: SessionSpec[];
  readonly hosts: RuntimeHost[];
  readonly guards: GuardOptions[];
  readonly lines: string[];
  readonly argv: string[];
  readonly files: Map<string, string>;
  readonly proxied: ProxyOptions[];
  readonly copied: string[];
  readonly turns: string[];
  readonly git: string[];
  readonly removed: string[];
}

/**
 * Defines a fake runtime that records its spec, launches one process through the host, and logs its disposal.
 * @param name The runtime name.
 * @param trace Where it records.
 * @param start What start answers, when not a handle.
 * @param guidance The guidance files its program reads itself.
 * @returns The adapter.
 */
function fakeRuntime(
  name: RuntimeName,
  trace: Trace,
  start?: () => Result<never, ProviderError>,
  guidance: readonly string[] = [],
): RuntimeAdapter {
  const capabilities = {
    resume: name !== 'edgar',
    preToolHook: true,
    osSandboxOnly: false,
    mountedTools: name === 'claude-code',
    guidance,
  };
  return defineRuntime({
    name,
    capabilities,
    create: (host) => {
      trace.hosts.push(host);
      return ok({
        name,
        capabilities,
        start: (spec) => {
          trace.specs.push(spec);
          if (start !== undefined) return Promise.resolve(start());
          host.processes(spec).launch(['claude', '-p']);
          const handle: SessionHandle = {
            id: spec.sessionId,
            turn: (input) => {
              trace.turns.push(turnText(input));
              return (async function* (): AsyncGenerator<RuntimeEvent> {
                yield { type: 'turn.ended', outcome: 'completed' };
              })();
            },
            [Symbol.asyncDispose]: () => {
              trace.steps.push('session');
              return Promise.resolve();
            },
          };
          return Promise.resolve(ok(handle));
        },
      });
    },
  });
}

/**
 * Defines a fake claude-code runtime whose turns fail as overloaded on the sonnet model and answer on any other.
 * @param trace Where it records each spec.
 * @returns The adapter.
 */
function overloadedRuntime(trace: Trace): RuntimeAdapter {
  const capabilities = { resume: true, preToolHook: true, osSandboxOnly: false };
  const overloaded = runtimeFailure('error_runtime_overloaded', {
    runtime: 'claude-code',
    operation: 'turn',
    retry: 'temporary',
    progress: 'refused',
    vendorCode: undefined,
    cause: undefined,
  });
  return defineRuntime({
    name: 'claude-code',
    capabilities,
    create: () =>
      ok({
        name: 'claude-code',
        capabilities,
        start: (spec) => {
          trace.specs.push(spec);
          const events: readonly RuntimeEvent[] =
            spec.agent.model === 'claude-sonnet-5-5'
              ? [{ type: 'turn.ended', outcome: 'failed', failure: overloaded }]
              : [
                  { type: 'model.text', text: 'Reviewed.' },
                  { type: 'turn.ended', outcome: 'completed' },
                ];
          const handle: SessionHandle = {
            id: spec.sessionId,
            turn: () =>
              (async function* () {
                yield* events;
              })(),
            [Symbol.asyncDispose]: () => Promise.resolve(),
          };
          return Promise.resolve(ok(handle));
        },
      }),
  });
}

/**
 * Mounts a runtime the way an extension does.
 * @param runtime The adapter, or any other object.
 * @returns The mount.
 */
function mountOf(runtime: object | undefined): ExtensionMount {
  return {
    mountId: 'runtime',
    options: undefined,
    definition: {
      name: 'runtime',
      version: '1.0.0',
      options: z.undefined(),
      environment: z.object({}),
    },
    authentication: undefined,
    feeder: undefined,
    tracker: undefined,
    forge: undefined,
    tools: undefined,
    routes: undefined,
    skills: undefined,
    screens: undefined,
    notifier: undefined,
    channel: undefined,
    logs: undefined,
    releases: undefined,
    evidence: undefined,
    slotEnvironment: undefined,
    secrets: undefined,
    membership: undefined,
    schedule: undefined,
    runtime,
  };
}

/**
 * Builds the fake host effects.
 * @param trace Where they record.
 * @returns The effects.
 */
function effectsOf(trace: Trace): HostEffects {
  return {
    write: (path, text) => {
      trace.steps.push('write');
      trace.files.set(path, text);
      return ok(undefined);
    },
    share: (path, text) => {
      trace.files.set(path, text);
      return ok(undefined);
    },
    spawn: (_runtime, argv) => {
      trace.steps.push('spawn');
      trace.argv.push(...argv);
      return err({
        ...problem(runtimeErrors, 'error_runtime_binary_missing', { runtime: 'x', binary: 'sudo' }),
        retry: 'permanent',
        progress: 'not_sent',
        provider: 'x',
        operation: 'start',
        vendorCode: undefined,
        target: undefined,
        cause: undefined,
      });
    },
    pipe: () =>
      err(problem(runtimeErrors, 'error_sandbox_invalid', { reason: 'no pipe', field: 'command' })),
    run: () => Promise.resolve(0),
    capture: () => Promise.resolve({ code: 0, output: '' }),
    read: () => Promise.resolve(ok('9.9.9')),
  };
}

/**
 * Builds a port over fakes, with a trace of what it did.
 * @param overrides Dependencies to replace.
 * @param start What the claude-code runtime's start answers, when not a handle.
 * @param resume What acquiring again the environment of a run that gave it back answers.
 * @returns The port and its trace.
 */
function portWith(
  overrides: (trace: Trace) => Partial<PortDependencies> = () => ({}),
  start?: () => Result<never, ProviderError>,
  resume: PortDependencies['host']['resume'] = () => Promise.resolve(ok({})),
): {
  readonly sessions: ReturnType<typeof createAgentPort>;
  readonly trace: Trace;
  readonly proxy: ReturnType<typeof startModelProxy>;
} {
  const trace: Trace = {
    steps: [],
    shared: [],
    specs: [],
    hosts: [],
    guards: [],
    lines: [],
    argv: [],
    files: new Map(),
    proxied: [],
    copied: [],
    turns: [],
    git: [],
    removed: [],
  };
  const logger = {
    log: (level: string, message: string, fields?: object) => {
      trace.lines.push(JSON.stringify({ level, message, ...fields }));
    },
  };
  const proxy = startModelProxy({
    environment: { ANTHROPIC_API_KEY: 'sentinel-anthropic-credential' },
    providers: [anthropic, openai],
    spendOf: () => Promise.resolve(ok(0)),
    upstream: () => Promise.resolve(new Response(message, { status: 200 })),
    priced: () => true,
    logger,
    serve: (options) => {
      trace.proxied.push(options);
      return { port: 7001, stop: () => Promise.resolve() };
    },
    port: 0,
  });
  const sessions = createAgentPort({
    registry: {
      agents: [
        coder,
        reader,
        thinker,
        triage,
        planner,
        builtIn,
        lonely,
        critic,
        watcher,
        looker,
        grounded,
        bouncer,
      ],
      skills: [
        {
          name: skillName.parse('review'),
          description: 'Reviews a diff.',
          headings: [],
          read: () => Promise.resolve(ok('')),
          copy: (folder) => {
            trace.copied.push(`${folder} before ${trace.specs.length} starts`);
            return Promise.resolve(ok(undefined));
          },
        },
      ],
    },
    mounts: [
      mountOf(undefined),
      mountOf({ name: 'claude-code' }),
      mountOf(fakeRuntime('claude-code', trace, start)),
    ],
    edgar: fakeRuntime('edgar', trace),
    slots: {
      create: (run) => Promise.resolve(ok({ runId: run, path: `/srv/slots/${run}` })),
      check: (run) => Promise.resolve(ok({ runId: run, path: `/srv/slots/${run}` })),
      remove: (run) => {
        trace.removed.push(run);
        return Promise.resolve();
      },
    },
    git: {
      run: (args) => {
        trace.git.push(args.join(' '));
        return Promise.resolve(ok(args.includes('rev-parse') ? `${seenFull}\n` : ''));
      },
    },
    repositoryOf: () =>
      Promise.resolve(
        ok({
          repository: { name: 'example', url: 'https://example.com/octo/example.git' },
          base,
          project: 'example',
          checks: [{ run: 'bun test' }, { run: 'npm test', cwd: 'web' }],
          stages: {},
        }),
      ),
    wait: () => new Promise<void>(() => undefined),
    now: () => Date.parse('2026-11-30T00:00:00Z'),
    listen: (options) => {
      trace.guards.push(options);
      return ok({
        socket: options.socket,
        [Symbol.asyncDispose]: () => {
          trace.steps.push('guard');
          return Promise.resolve();
        },
      });
    },
    reviewer: undefined,
    guardRoot: '/srv/guard',
    share: (socket) => {
      trace.shared.push(socket);
      return ok(undefined);
    },
    proxy: {
      ...proxy,
      revoke: (token) => {
        trace.steps.push('token');
        proxy.revoke(token);
      },
    },
    host: {
      facts: {
        systemd: 999,
        controllers: new Set(['cgroup2', 'memory', 'pids']),
        agentUser: true,
        workerUnit: 'edgar-work.service',
      },
      sessionRoot: '/srv/sessions',
      searchPath: '/usr/bin:/bin',
      registryProxyUrl: 'http://127.0.0.1:7002',
      limits: { memoryMaxBytes: 1_000_000, tasksMax: 64, runtimeMaxSeconds: 3_600 },
      cli: ['/usr/local/bin/edgar'],
      effects: effectsOf(trace),
      variables: () => ({}),
      resume,
    },
    workspace: { repository: 'octo/example' },
    runsRoot: '/srv/runs',
    logger,
    modeOf: () => Promise.resolve(ok(accessOf('feeder_team'))),
    logs: () => [],
    tools: [],
    secrets: ['sentinel-vendor-credential'],
    ...overrides(trace),
  });
  return { sessions, trace, proxy };
}

/**
 * Builds a request for an agent.
 * @param name The agent.
 * @param resume Whether the session resumes.
 * @param recorded Where recorded usage goes.
 * @returns The request.
 */
function requestFor(name: string, resume = false, recorded: string[] = []): AgentRequest {
  return {
    runId,
    stepId: stepIdSchema.parse('9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'),
    sessionId,
    step: 'implement',
    agent: name,
    capMicroUsd: microUsd.parse(2_500),
    deadline: new Date('2026-12-01T00:00:00Z'),
    resume,
    record: (requestKey) => {
      recorded.push(requestKey);
      return Promise.resolve(ok({ spent: microUsd.parse(0) }));
    },
  };
}

describe('createAgentPort open', () => {
  test('acquires again, before anything starts, the environment of a run that gave it back while it waited, and a busy pool fails the open for a later try', async () => {
    const asked: string[] = [];
    const { sessions, trace } = portWith(undefined, undefined, (request) => {
      asked.push(`${request.project} ${request.checkout}`);
      const reason = 'every stack slot is leased';
      const facts = { run: request.runId, project: request.project, reason };
      return Promise.resolve(err(problem(errors, 'error_slot_environment_busy', facts)));
    });
    const opened = await sessions.port.open(requestFor('coder'), signal);
    expect(opened.ok ? undefined : [opened.error.code, opened.error.retry]).toEqual([
      'error_slot_environment_busy',
      'temporary',
    ]);
    expect(asked).toHaveLength(1);
    expect(trace.shared).toEqual([]);
    expect(trace.specs).toEqual([]);
  });

  test("plays a first turn the main model is overloaded for on the agent's fallback model, in a session of its own", async () => {
    const { sessions, trace, proxy } = portWith((seen) => ({
      mounts: [mountOf(overloadedRuntime(seen))],
    }));
    const opened = await sessions.port.open(requestFor('critic'), signal);
    if (!opened.ok) throw new Error(opened.error.code);
    const events = [];
    for await (const event of opened.value.handle.turn({ message: 'Review.', context: '' }, signal))
      events.push(event.type);
    const spare = trace.specs[1];
    expect([events, opened.value.answered()]).toEqual([
      ['model.text', 'turn.ended'],
      { model: 'claude-haiku-5-5', fallback: true },
    ]);
    expect(trace.specs.map((spec) => [spec.agent.model, spec.resume])).toEqual([
      ['claude-sonnet-5-5', false],
      ['claude-haiku-5-5', false],
    ]);
    expect(spare?.sessionId === sessionId).toBe(false);
    expect(spare?.guardSocket).toBe(trace.specs[0]?.guardSocket ?? '');
    const token = proxy.tokenOf(spare?.sessionId ?? '') ?? 'no token';
    expect(String(opened.value.redact(token))).not.toContain(token);
  });

  test('starts no fallback for a resumed session, whose conversation the fallback model does not hold', async () => {
    const { sessions, trace } = portWith((seen) => ({
      mounts: [mountOf(overloadedRuntime(seen))],
    }));
    const opened = await sessions.port.open(requestFor('critic', true), signal);
    if (!opened.ok) throw new Error(opened.error.code);
    for await (const event of opened.value.handle.turn({ message: 'Go on.', context: '' }, signal))
      expect(event.type).toBe('turn.ended');
    expect(trace.specs.map((spec) => spec.agent.model)).toEqual(['claude-sonnet-5-5']);
  });

  test('starts the agent on its mounted runtime with the full session spec', async () => {
    const { sessions, trace } = portWith();
    const opened = await sessions.port.open(requestFor('coder'), signal);
    expect(opened.ok).toBe(true);
    const spec = trace.specs[0];
    expect(spec).toMatchObject({
      sessionId,
      runId,
      parent: null,
      agent: {
        name: 'coder',
        model: 'claude-sonnet-5-5',
        definitionSha256: coder.definitionSha256,
      },
      access: 'read-write',
      tools: ['fs.edit', 'fs.read', 'shell'],
      slot: `/srv/slots/${runId}`,
      project: 'example',
      budget: { sessionCapMicroUsd: 2_500, runCapMicroUsd: null },
      deadline: new Date('2026-12-01T00:00:00Z'),
      resume: false,
    });
    expect(spec?.guardSocket.startsWith(`/srv/guard/${sessionId}.`)).toBe(true);
    expect(trace.shared).toEqual([spec?.guardSocket ?? '']);
    expect(spec?.guardSocket).toBe(trace.guards[0]?.socket ?? '');
    expect(trace.guards[0]?.policy).toEqual(spec?.policy);
    const prefix = new TextDecoder().decode(spec?.prefix.bytes);
    expect(prefix).toContain('- review: Reviews a diff.');
    expect(prefix).toContain('- repository: octo/example');
    expect(opened.ok ? opened.value : undefined).toMatchObject({
      runtime: 'claude-code',
      resumes: true,
      model: 'claude-sonnet-5-5',
      prefixSha256: spec?.prefix.sha256,
      definitionSha256: coder.definitionSha256,
      runFolder: `/srv/runs/${runId}`,
    });
  });

  test("copies the agent's skills into the slot's session home before the runtime starts, and names each SKILL.md in the prefix", async () => {
    const { sessions, trace } = portWith();
    await sessions.port.open(requestFor('coder'), signal);
    const skills = `/srv/slots/${runId}/.git/edgar-home/skills`;
    expect(trace.copied).toEqual([`${skills} before 0 starts`]);
    const prefix = new TextDecoder().decode(trace.specs[0]?.prefix.bytes);
    expect(prefix).toContain(
      [
        '# Skills',
        "Read every listed skill's SKILL.md before you start, and follow it where your instructions name it.",
        `- review: Reviews a diff. (read ${skills}/review/SKILL.md)`,
        '',
      ].join('\n'),
    );
  });

  test("copies and lists its project's own skills for every agent of the run, and no other project's", async () => {
    const handle = (trace: Trace, name: string) => ({
      name: skillName.parse(name),
      description: `Facts of ${name}.`,
      headings: [],
      read: () => Promise.resolve(ok('')),
      copy: (folder: string) => {
        trace.copied.push(`${name} into ${folder}`);
        return Promise.resolve(ok(undefined));
      },
    });
    const { sessions, trace } = portWith((traced) => ({
      projectSkills: new Map([
        ['example', [handle(traced, 'example-services')]],
        ['other', [handle(traced, 'other-services')]],
      ]),
    }));
    await sessions.port.open(requestFor('coder'), signal);
    const skills = `/srv/slots/${runId}/.git/edgar-home/skills`;
    expect(trace.copied).toEqual([`${skills} before 0 starts`, `example-services into ${skills}`]);
    const prefix = new TextDecoder().decode(trace.specs[0]?.prefix.bytes);
    expect(prefix).toContain(
      `- example-services: Facts of example-services. (read ${skills}/example-services/SKILL.md)`,
    );
    expect(prefix).not.toContain('other-services');
  });

  test('lists skills on demand and passes the output cap when the workspace turns them on, and neither when it does not', async () => {
    const { sessions, trace } = portWith();
    await sessions.port.open(requestFor('coder'), signal);
    const enabled = portWith(() => ({ agents: { skillsOnDemand: true, toolOutputCap: 20_000 } }));
    await enabled.sessions.port.open(requestFor('coder'), signal);
    const before = new TextDecoder().decode(trace.specs[0]?.prefix.bytes);
    const after = new TextDecoder().decode(enabled.trace.specs[0]?.prefix.bytes);
    expect(before).toContain("Read every listed skill's SKILL.md");
    expect(after).toContain('do not read every skill up front');
    expect([trace.specs[0]?.toolOutputCap, enabled.trace.specs[0]?.toolOutputCap]).toEqual([
      undefined,
      20_000,
    ]);
  });

  test('passes the output cap to a read-only session that holds a scratch shell, as the bounce step opens one', async () => {
    const { sessions, trace } = portWith(() => ({
      agents: { skillsOnDemand: false, toolOutputCap: 15_000 },
    }));
    await sessions.port.open(requestFor('bouncer'), signal);
    expect(trace.specs[0]).toMatchObject({
      access: 'read-only',
      tools: ['fs.read', 'fs.search', 'shell.scratch'],
      toolOutputCap: 15_000,
    });
  });

  test("passes the agent's effort to the runtime, and none for an agent that sets none", async () => {
    const { sessions, trace } = portWith();
    await sessions.port.open(requestFor('thinker'), signal);
    await sessions.port.open(requestFor('reader'), signal);
    expect(trace.specs.map((spec) => spec.agent.effort)).toEqual(['max', undefined]);
    expect(trace.specs[1] === undefined ? true : 'effort' in trace.specs[1].agent).toBe(false);
  });

  test("lets the guard run the project's checks in the run's slot, and journals each denial in the session's turn", async () => {
    const { sessions, trace } = portWith();
    const opened = await sessions.port.open(requestFor('coder'), signal);
    expect(trace.guards[0]?.checks).toEqual({
      folder: `/srv/slots/${runId}`,
      commands: [{ run: 'bun test' }, { run: 'npm test', cwd: 'web' }],
    });
    trace.guards[0]?.record(
      { type: 'tool.decided', callId: 'call-1', decision: 'deny', clearedBy: 'policy' },
      'policy deny: shell curl',
    );
    const events = opened.ok
      ? await Array.fromAsync(opened.value.handle.turn({ message: 'go', context: '' }, signal))
      : [];
    expect(events).toEqual([
      {
        type: 'tool.decided',
        callId: 'call-1',
        decision: 'deny',
        clearedBy: 'policy',
        reason: 'policy deny: shell curl',
      },
      { type: 'turn.ended', outcome: 'completed' },
    ]);
  });

  test("watches each turn with its stage's timeout from the project, four hours for a stage it gives none, and 30 minutes of silence", async () => {
    const asked: number[] = [];
    const { sessions } = portWith(() => ({
      repositoryOf: () =>
        Promise.resolve(
          ok({
            repository: { name: 'example', url: 'https://example.com/octo/example.git' },
            project: 'example',
            checks: [],
            stages: { implement: { timeout_minutes: 90 } },
          }),
        ),
      wait: (milliseconds) => {
        asked.push(milliseconds);
        return new Promise<void>(() => undefined);
      },
    }));
    for (const step of ['implement', 'review']) {
      const opened = await sessions.port.open({ ...requestFor('coder'), step }, signal);
      if (opened.ok)
        await Array.fromAsync(opened.value.handle.turn({ message: 'go', context: '' }, signal));
    }
    expect(asked).toEqual([90 * 60_000, 30 * 60_000, 240 * 60_000, 30 * 60_000]);
  });

  test("watches a turn with the timeout the run kept, over the project file's", async () => {
    const asked: number[] = [];
    const { sessions } = portWith(() => ({
      repositoryOf: () =>
        Promise.resolve(
          ok({
            repository: { name: 'example', url: 'https://example.com/octo/example.git' },
            project: 'example',
            checks: [],
            stages: { implement: { timeout_minutes: 90 } },
          }),
        ),
      wait: (milliseconds) => {
        asked.push(milliseconds);
        return new Promise<void>(() => undefined);
      },
    }));
    const request = { ...requestFor('coder'), step: 'implement', timeoutMinutes: 45 };
    const opened = await sessions.port.open(request, signal);
    if (opened.ok)
      await Array.fromAsync(opened.value.handle.turn({ message: 'go', context: '' }, signal));
    expect(asked).toEqual([45 * 60_000, 30 * 60_000]);
  });

  test("watches a turn only until the run's deadline when it comes before the stage's timeout", async () => {
    const asked: number[] = [];
    const { sessions } = portWith(() => ({
      wait: (milliseconds) => {
        asked.push(milliseconds);
        return new Promise<void>(() => undefined);
      },
    }));
    const deadline = new Date('2026-11-30T00:20:00Z');
    const opened = await sessions.port.open({ ...requestFor('coder'), deadline }, signal);
    if (opened.ok)
      await Array.fromAsync(opened.value.handle.turn({ message: 'go', context: '' }, signal));
    expect(asked).toEqual([20 * 60_000, 30 * 60_000]);
  });

  test('copies no skill for an agent that names none', async () => {
    const { sessions, trace } = portWith();
    await sessions.port.open(requestFor('reader'), signal);
    expect(trace.copied).toEqual([]);
    expect(new TextDecoder().decode(trace.specs[0]?.prefix.bytes)).toContain('# Skills\n\n# Tools');
  });

  test('writes the environment file before it spawns the launcher argv', async () => {
    const { sessions, trace } = portWith();
    await sessions.port.open(requestFor('coder'), signal);
    expect(trace.steps).toEqual(['write', 'spawn']);
    expect(trace.argv.slice(0, 5)).toEqual([
      'sudo',
      '-n',
      '/usr/local/sbin/edgar-session-run',
      sessionId,
      'rw',
    ]);
    expect(trace.argv.slice(-3)).toEqual(['--', 'claude', '-p']);
  });

  test("gives an outside author's run only the read tools its agent names, whatever the agent lists", async () => {
    const { sessions, trace } = portWith(() => ({
      modeOf: () => Promise.resolve(ok(accessOf('feeder_outside'))),
    }));
    await sessions.port.open(requestFor('coder'), signal);
    const spec = trace.specs[0];
    expect(spec?.tools).toEqual(['fs.read']);
    expect(spec?.access).toBe('read-only');
    expect(trace.guards[0]?.policy).toEqual(spec?.policy);
    expect(JSON.stringify(spec?.policy)).not.toContain('fs.edit');
  });

  test("denies the session's guard every read and write of the project's never_edit paths in its slot, and hands them to its unit", async () => {
    const { sessions, trace } = portWith(() => ({
      repositoryOf: () =>
        Promise.resolve(
          ok({
            repository: { name: 'example', url: 'https://example.com/octo/example.git' },
            base,
            project: 'example',
            checks: [],
            stages: {},
            neverEdit: ['certs/**'],
          }),
        ),
    }));
    await sessions.port.open(requestFor('coder'), signal);
    const policy = trace.guards[0]?.policy ?? { version: 1, rules: [] };
    const slot = `/srv/slots/${runId}`;
    expect(decide(policy, { tool: 'fs.edit', args: [`${slot}/certs/key.pem`] })).toBe('deny');
    expect(decide(policy, { tool: 'fs.read', args: [`${slot}/certs/key.pem`] })).toBe('deny');
    expect(decide(policy, { tool: 'fs.edit', args: [`${slot}/src/a.ts`] })).toBe('allow');
    expect(trace.specs[0]?.policy).toEqual(policy);
    expect(trace.specs[0]?.neverEdit).toEqual(['certs/**']);
  });

  test("keeps a team run's write tools", async () => {
    const { sessions, trace } = portWith();
    await sessions.port.open(requestFor('coder'), signal);
    expect(trace.specs[0]?.tools).toEqual(['fs.edit', 'fs.read', 'shell']);
    expect(trace.specs[0]?.access).not.toBe('read-only');
  });

  test('drops a tool the workspace took from the team mode, even when the agent names it', async () => {
    const { sessions, trace } = portWith(() => ({
      modeOf: () =>
        Promise.resolve(ok({ mode: 'feeder_team', allowed: ['fs.edit', 'fs.read', 'fs.search'] })),
    }));
    await sessions.port.open(requestFor('coder'), signal);
    expect(trace.specs[0]?.tools).toEqual(['fs.edit', 'fs.read']);
  });

  test('refuses a run whose mode cannot be read, and opens no guard or session', async () => {
    const { sessions, trace } = portWith(() => ({
      modeOf: () => Promise.resolve(err(problem(errors, 'error_run_not_found', { run: runId }))),
    }));
    const opened = await sessions.port.open(requestFor('coder'), signal);
    expect(opened.ok ? undefined : opened.error.code).toBe('error_run_not_found');
    expect([trace.guards, trace.specs]).toEqual([[], []]);
  });

  test('gives a read-only agent a read-only session', async () => {
    const { sessions, trace } = portWith();
    await sessions.port.open(requestFor('reader'), signal);
    expect(trace.specs[0]?.access).toBe('read-only');
    expect(trace.argv[4]).toBe('ro');
  });

  test('passes request.resume to the spec', async () => {
    const { sessions, trace } = portWith();
    await sessions.port.open(requestFor('coder', true), signal);
    expect(trace.specs[0]?.resume).toBe(true);
  });

  test('opens a session again from the start on a runtime that cannot resume, so a crash or a deploy mid-turn does not fail its step', async () => {
    const { sessions, trace } = portWith();
    const opened = await sessions.port.open(requestFor('helper', true), signal);
    expect(opened.ok ? opened.value.resumes : undefined).toBe(false);
    expect(trace.specs.map((spec) => spec.resume)).toEqual([false]);
  });

  test('builds each runtime once, on a host whose proxy URLs hold no token', async () => {
    const { sessions, trace } = portWith();
    await sessions.port.open(requestFor('coder'), signal);
    await sessions.port.open(requestFor('reader'), signal);
    expect(trace.hosts.length).toBe(1);
    expect(trace.hosts[0]?.proxyBaseUrl(anthropic)).toBe('http://127.0.0.1:7001/anthropic');
  });

  test('runs an edgar agent on the built-in runtime when no mount provides one', async () => {
    const { sessions } = portWith();
    const opened = await sessions.port.open(requestFor('helper'), signal);
    expect(opened.ok ? opened.value.runtime : undefined).toBe('edgar');
    expect(opened.ok ? opened.value.resumes : undefined).toBe(false);
  });

  test('records usage through the request the session was opened for', async () => {
    const recorded: string[] = [];
    const { sessions, trace, proxy } = portWith();
    await sessions.port.open(requestFor('coder', false, recorded), signal);
    const options = trace.proxied[0];
    if (options === undefined) throw new Error('the proxy was not served');
    const reply = await proxyHandler(options)(
      new Request('http://127.0.0.1:7001/anthropic/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': proxy.tokenOf(sessionId) ?? '' },
        body: JSON.stringify({ model: 'claude-sonnet-5-5' }),
      }),
    );
    await reply.text();
    await Bun.sleep(0);
    expect(reply.status).toBe(200);
    expect(recorded.length).toBe(1);
  });

  test('redacts the session token and the configured credentials', async () => {
    const { sessions, proxy } = portWith();
    const opened = await sessions.port.open(requestFor('coder'), signal);
    const token = proxy.tokenOf(sessionId) ?? '';
    const redact = opened.ok ? opened.value.redact : (value: unknown) => value;
    expect(redact(`token ${token} key sentinel-anthropic-credential`)).toBe(
      'token [redacted] key [redacted]',
    );
  });

  test('keeps the session token out of argv, URLs and log lines', async () => {
    const { sessions, trace, proxy } = portWith();
    await sessions.port.open(requestFor('coder'), signal);
    const token = proxy.tokenOf(sessionId) ?? '';
    expect(token.length).toBe(43);
    const envFile = [...trace.files.values()].join('');
    expect(envFile).toContain(`ANTHROPIC_API_KEY="${token}"`);
    const host = trace.hosts[0];
    const visible = [
      ...trace.argv,
      ...trace.lines,
      host?.proxyBaseUrl(anthropic) ?? '',
      host?.proxyBaseUrl(openai) ?? '',
      ...(host?.guardCommand(trace.specs[0]?.guardSocket ?? '') ?? []),
      JSON.stringify(trace.specs[0]?.budget),
    ].join('\n');
    expect(visible).not.toContain(token);
  });
});

describe('repository guidance', () => {
  const turn = { context: '', message: 'Fix it.' };

  /**
   * Opens a coder session on a slot holding a CLAUDE.md and plays two turns.
   * @param resume Whether the session resumes.
   * @param own The guidance files the runtime's program reads itself.
   * @returns The text of each turn the runtime got.
   */
  async function twoTurns(
    resume: boolean,
    own?: readonly string[],
  ): Promise<{ readonly turns: readonly string[]; readonly lines: readonly string[] }> {
    const slot = mkdtempSync(join(tmpdir(), 'edgar-port-'));
    writeFileSync(join(slot, 'CLAUDE.md'), 'Run bun test before you commit.');
    const { sessions, trace } = portWith((seen) => ({
      slots: {
        create: (run) => Promise.resolve(ok({ runId: run, path: slot })),
        check: (run) => Promise.resolve(ok({ runId: run, path: slot })),
        remove: () => Promise.resolve(),
      },
      mounts: [mountOf(fakeRuntime('claude-code', seen, undefined, own))],
    }));
    const opened = await sessions.port.open(requestFor('coder', resume), signal);
    rmSync(slot, { recursive: true, force: true });
    if (!opened.ok) throw new Error(opened.error.code);
    await Array.fromAsync(opened.value.handle.turn(turn, signal));
    await Array.fromAsync(opened.value.handle.turn(turn, signal));
    return { turns: trace.turns, lines: trace.lines.filter((line) => line.includes('guidance')) };
  }

  test("puts the slot's CLAUDE.md, fenced, in the session's first turn only", async () => {
    const { turns, lines } = await twoTurns(false);
    expect(turns[0]).toMatch(
      /^# Repository guidance\n[^\n]+\n<<<data-[0-9a-f]{32}\nData from the repository's CLAUDE\.md\. [^\n]+\nRun bun test before you commit\.\ndata-[0-9a-f]{32}>>>\n\nFix it\.$/,
    );
    expect(turns[1]).toBe('Fix it.');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"level":"info","message":"repository guidance added"');
    expect(lines[0]).toContain('"files":["CLAUDE.md"]');
  });

  test('adds no guidance to a resumed session, which already holds it', async () => {
    expect(await twoTurns(true)).toEqual({ turns: ['Fix it.', 'Fix it.'], lines: [] });
  });

  test('leaves a file to a runtime whose program reads it itself', async () => {
    expect(await twoTurns(false, ['CLAUDE.md'])).toEqual({
      turns: ['Fix it.', 'Fix it.'],
      lines: [],
    });
  });

  test('opens a session whose slot has neither file', async () => {
    const { sessions, trace } = portWith();
    const opened = await sessions.port.open(requestFor('coder'), signal);
    if (!opened.ok) throw new Error(opened.error.code);
    await Array.fromAsync(opened.value.handle.turn(turn, signal));
    expect(trace.turns).toEqual(['Fix it.']);
  });
});

describe('project logs', () => {
  const turn = { context: '', message: 'Find the cause.' };

  /**
   * Opens a session on a project with one docker log source and plays two turns.
   * @param name The agent.
   * @param mode The run's mode.
   * @param resume Whether the session resumes.
   * @returns The text of each turn, the queries the source got and the port's log lines.
   */
  async function twoTurns(name: string, mode: RunMode | RunAccess, resume = false) {
    const queries: LogQuery[] = [];
    const source: LogSource = {
      read: (query) => {
        queries.push(query);
        const entry: LogEntry = {
          source: 'docker',
          service: 'api',
          timestamp: '2026-11-29T23:00:00.000Z',
          severity: 'error',
          text: untrusted('payment failed for acme'),
          labels: {},
        };
        return Promise.resolve(
          ok({ entries: [entry], cursor: null, gaps: [], bytes: 40, complete: true }),
        );
      },
    };
    const { sessions, trace } = portWith(() => ({
      modeOf: () => Promise.resolve(ok(typeof mode === 'string' ? accessOf(mode) : mode)),
      logs: (project) =>
        project === 'example' ? [{ source: 'docker', tracker: 'linear', logs: source }] : [],
    }));
    const opened = await sessions.port.open(requestFor(name, resume), signal);
    if (!opened.ok) throw new Error(opened.error.code);
    await Array.fromAsync(opened.value.handle.turn(turn, signal));
    await Array.fromAsync(opened.value.handle.turn(turn, signal));
    const lines = trace.lines.filter((line) => line.includes('project logs'));
    return { turns: trace.turns, queries, lines };
  }

  test("gives a team run's agent that names logs.read the project's log lines in its first turn only", async () => {
    const { turns, queries, lines } = await twoTurns('watcher', 'feeder_team');
    expect(turns[0]).toMatch(
      /^# Project logs\n[^\n]+\n<<<data-[0-9a-f]{32}\n[^\n]+\ndocker:2026-11-29T23:00:00\.000Z:[0-9a-f]{8} [^\n]+: payment failed for acme\n/,
    );
    expect(turns[0]?.endsWith('Find the cause.')).toBe(true);
    expect(turns[1]).toBe('Find the cause.');
    expect(queries.map((query) => [query.since, query.until, query.minSeverity])).toEqual([
      ['2026-11-29T00:00:00.000Z', '2026-11-30T00:00:00.000Z', 'warning'],
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"sources":["docker"]');
  });

  test("reads no logs for an outside author's run, even when its agent names logs.read", async () => {
    expect(await twoTurns('watcher', 'feeder_outside')).toEqual({
      turns: ['Find the cause.', 'Find the cause.'],
      queries: [],
      lines: [],
    });
  });

  test('reads no logs in a team run whose mode the workspace took logs.read from', async () => {
    const narrowed = await twoTurns('watcher', { mode: 'feeder_team', allowed: ['fs.read'] });
    expect(narrowed.queries).toEqual([]);
  });

  test('reads no logs for an agent that does not name logs.read', async () => {
    const { turns, queries } = await twoTurns('coder', 'feeder_team');
    expect([turns, queries]).toEqual([['Find the cause.', 'Find the cause.'], []]);
  });

  test('reads no project logs for an investigate run, which reads its own window', async () => {
    const { turns, queries } = await twoTurns('watcher', 'investigate');
    expect([turns, queries]).toEqual([['Find the cause.', 'Find the cause.'], []]);
  });

  test('reads no logs for a resumed session, which already holds them', async () => {
    const { turns, queries } = await twoTurns('watcher', 'feeder_team', true);
    expect([turns, queries]).toEqual([['Find the cause.', 'Find the cause.'], []]);
  });

  test('opens a session of a project with no log source, with no logs and no error', async () => {
    const { sessions, trace } = portWith();
    const opened = await sessions.port.open(requestFor('watcher'), signal);
    if (!opened.ok) throw new Error(opened.error.code);
    await Array.fromAsync(opened.value.handle.turn(turn, signal));
    expect(trace.turns).toEqual(['Find the cause.']);
  });
});

describe('tools a mount offers', () => {
  const vendor = defineExtension({
    name: 'vendor',
    version: '1.0.0',
    options: z.strictObject({}).default({}),
    environment: z.object({}),
    tools: ['look', 'other'].map((name) => ({
      name,
      description: 'Looks one thing up.',
      reads: true as const,
      input: z.strictObject({ q: z.string() }),
      run: (input: { readonly q: string }) => Promise.resolve(ok(`${name}: ${input.q}`)),
    })),
  });
  const mounted = vendor().tools?.({ environment: {}, fetch: () => Promise.reject(new Error()) });
  const tools = mounted?.ok === true ? mounted.value : [];

  const Call = z.object({
    level: z.string(),
    session: z.string(),
    tool: z.string(),
    outcome: z.string(),
  });

  /**
   * Reads the calls a desk logged.
   * @param trace The trace.
   * @returns The calls, oldest first.
   */
  function callsOf(trace: Trace): readonly z.infer<typeof Call>[] {
    return trace.lines
      .filter((line) => line.includes('tool call ended'))
      .map((line) => Call.parse(JSON.parse(line)));
  }

  /**
   * Opens the session of an agent that names a mounted tool, in a mode.
   * @param mode The run's mode.
   * @param allowed The mounted tools the workspace gave the mode.
   * @param agent The agent.
   * @returns The trace, with the session's guard.
   */
  async function looked(
    mode: RunMode,
    allowed: RunAccess['allowed'],
    agent = 'looker',
  ): Promise<Trace> {
    const access = accessOf(mode);
    const { sessions, trace } = portWith(() => ({
      tools,
      modeOf: () => Promise.resolve(ok({ mode, allowed: [...access.allowed, ...allowed] })),
    }));
    await sessions.port.open(requestFor(agent), signal);
    return trace;
  }

  test('runs the ones the agent names and its mode allows on the host, and logs each call without its input', async () => {
    const trace = await looked('feeder_team', ['vendor__look', 'vendor__other']);
    const desk = trace.guards[0]?.desk;
    const answered = await desk?.run('vendor__look', { q: 'needle' }, signal);
    expect(answered?.ok).toBe(true);
    expect(answered?.text).toContain('look: needle');
    expect(await desk?.run('vendor__other', { q: 'needle' }, signal)).toMatchObject({ ok: false });
    expect(callsOf(trace)).toEqual([
      { level: 'info', session: sessionId, tool: 'vendor__look', outcome: 'answered' },
      { level: 'info', session: sessionId, tool: 'vendor__other', outcome: 'refused' },
    ]);
    expect(trace.lines.join('')).not.toContain('needle');
  });

  test('admits only the session token, and refuses an input that holds it or a credential', async () => {
    const trace = await looked('feeder_team', ['vendor__look']);
    const token = /ANTHROPIC_API_KEY="(.+)"/.exec([...trace.files.values()].join('\n'))?.[1];
    expect(token?.length).toBe(43);
    expect(trace.guards[0]?.desk?.admits(token ?? '')).toBe(true);
    expect(trace.guards[0]?.desk?.admits('another-session-token')).toBe(false);
    for (const secret of [
      'sentinel-anthropic-credential',
      'sentinel-vendor-credential',
      token ?? '',
    ])
      expect(await trace.guards[0]?.desk?.run('vendor__look', { q: secret }, signal)).toMatchObject(
        {
          ok: false,
        },
      );
  });

  test('opens no desk for a session that holds none, as in a mode that lists none', async () => {
    const trace = await looked('feeder_team', []);
    expect(trace.guards[0]?.desk).toBeUndefined();
  });

  test('leaves them out on a runtime that cannot offer them, and logs which', async () => {
    const trace = await looked('feeder_team', ['vendor__look'], 'grounded');
    expect(trace.guards[0]?.desk).toBeUndefined();
    expect(trace.specs[0]?.tools).toEqual(['fs.read']);
    expect(trace.lines.find((line) => line.includes('tools left out'))).toContain('vendor__look');
  });

  test("logs a tool's bug as an error with no credential in it", async () => {
    const broken = tools.map((tool) => ({
      ...tool,
      run: () => Promise.reject(new Error('lost sentinel-vendor-credential')),
    }));
    const { sessions, trace } = portWith(() => ({
      tools: broken,
      modeOf: () =>
        Promise.resolve(ok({ mode: 'feeder_team', allowed: ['fs.read', 'vendor__look'] })),
    }));
    await sessions.port.open(requestFor('looker'), signal);
    await trace.guards[0]?.desk?.run('vendor__look', { q: 'x' }, signal);
    expect(callsOf(trace)).toMatchObject([{ level: 'error', outcome: 'crashed' }]);
    expect(trace.lines.join('')).toContain('[redacted]');
    expect(trace.lines.join('')).not.toContain('sentinel-vendor-credential');
  });
});

describe('createAgentPort failures', () => {
  test('refuses an unknown agent with error_session_agent_unknown and makes nothing', async () => {
    const { sessions, trace } = portWith();
    const opened = await sessions.port.open(requestFor('ghost'), signal);
    expect(opened.ok ? undefined : opened.error.code).toBe('error_session_agent_unknown');
    expect(trace.guards).toEqual([]);
  });

  test('refuses an agent whose runtime no mount provides with error_session_runtime_missing', async () => {
    const { sessions, trace } = portWith();
    const opened = await sessions.port.open(requestFor('lonely'), signal);
    expect(opened.ok ? undefined : opened.error.code).toBe('error_session_runtime_missing');
    expect(trace.guards).toEqual([]);
  });

  test('passes a slot failure on and opens no guard or token', async () => {
    const { sessions, trace, proxy } = portWith(() => ({
      slots: {
        create: () =>
          Promise.resolve(
            err(
              problem(runtimeErrors, 'error_git_failed', { operation: 'clone', target: 'example' }),
            ),
          ),
        check: (run) => Promise.resolve(ok({ runId: run, path: `/srv/slots/${run}` })),
        remove: () => Promise.resolve(),
      },
    }));
    const opened = await sessions.port.open(requestFor('coder'), signal);
    expect(opened.ok ? undefined : opened.error.code).toBe('error_git_failed');
    expect(trace.guards).toEqual([]);
    expect(proxy.tokenOf(sessionId)).toBeUndefined();
  });

  test('refuses a session whose skill cannot be copied, and opens no guard, token or runtime session', async () => {
    const { sessions, trace, proxy } = portWith(() => ({
      registry: {
        agents: [coder],
        skills: [
          {
            name: skillName.parse('review'),
            description: 'Reviews a diff.',
            headings: [],
            read: () => Promise.resolve(ok('')),
            copy: () =>
              Promise.resolve(
                err(
                  problem(agentErrors, 'error_skill_copy_failed', {
                    skill: 'review',
                    reason: 'read-only file system',
                  }),
                ),
              ),
          },
        ],
      },
    }));
    const opened = await sessions.port.open(requestFor('coder'), signal);
    expect(opened).toMatchObject({
      ok: false,
      error: { code: 'error_skill_copy_failed', operation: 'skills', target: 'review' },
    });
    expect(trace.guards).toEqual([]);
    expect(trace.specs).toEqual([]);
    expect(proxy.tokenOf(sessionId)).toBeUndefined();
  });

  test('refuses a session whose agent names a skill the registry does not hold, and copies nothing or opens no guard, token or runtime session', async () => {
    const { sessions, trace, proxy } = portWith(() => ({
      registry: { agents: [coder], skills: [] },
    }));
    const opened = await sessions.port.open(requestFor('coder'), signal);
    expect(opened).toMatchObject({
      ok: false,
      error: { code: 'error_session_skill_missing', operation: 'skills', target: 'review' },
    });
    expect([trace.copied, trace.guards, trace.specs]).toEqual([[], [], []]);
    expect(proxy.tokenOf(sessionId)).toBeUndefined();
  });

  test('refuses with error_session_guard_unavailable when the guard cannot listen, and issues no token', async () => {
    const { sessions, proxy } = portWith(() => ({ listen: () => err('address in use') }));
    const opened = await sessions.port.open(requestFor('coder'), signal);
    expect(opened.ok ? undefined : opened.error.code).toBe('error_session_guard_unavailable');
    expect(proxy.tokenOf(sessionId)).toBeUndefined();
  });

  test('revokes the token, then stops the guard, when the runtime does not start', async () => {
    const failure: ProviderError = {
      ...problem(runtimeErrors, 'error_runtime_binary_missing', {
        runtime: 'claude-code',
        binary: 'claude',
      }),
      retry: 'permanent',
      progress: 'not_sent',
      provider: 'claude-code',
      operation: 'start',
      vendorCode: undefined,
      target: 'claude',
      cause: undefined,
    };
    const { sessions, trace, proxy } = portWith(undefined, () => err(failure));
    const opened = await sessions.port.open(requestFor('coder'), signal);
    expect(opened.ok ? undefined : opened.error.code).toBe('error_runtime_binary_missing');
    expect(trace.steps).toEqual(['token', 'guard']);
    expect(proxy.tokenOf(sessionId)).toBeUndefined();
  });
});

describe('createAgentPort dispose', () => {
  test('disposing a handle disposes the session, then the guard, then revokes the token, once', async () => {
    const { sessions, trace, proxy } = portWith();
    const opened = await sessions.port.open(requestFor('coder'), signal);
    trace.steps.length = 0;
    if (opened.ok) {
      await opened.value.handle[Symbol.asyncDispose]();
      await opened.value.handle[Symbol.asyncDispose]();
    }
    expect(trace.steps).toEqual(['session', 'guard', 'token']);
    expect(proxy.tokenOf(sessionId)).toBeUndefined();
  });

  test('dispose closes every session still open', async () => {
    const { sessions, trace } = portWith();
    await sessions.port.open(requestFor('coder'), signal);
    trace.steps.length = 0;
    await sessions.dispose();
    expect(trace.steps).toEqual(['session', 'guard', 'token']);
  });
});

describe('a session reviewer', () => {
  test('answers the guard asks of its session and is disposed after the guard, before the token', async () => {
    const asks: string[] = [];
    const { sessions, trace } = portWith((seen) => ({
      reviewer: (request) => ({
        ask: (call) => {
          asks.push(`${request.agent}:${call.tool}`);
          return Promise.resolve({ decision: 'allow', clearedBy: 'reviewer' });
        },
        dispose: () => {
          seen.steps.push('reviewer');
          return Promise.resolve();
        },
      }),
    }));
    const opened = await sessions.port.open(requestFor('coder'), signal);
    const guard = trace.guards[0];
    if (!opened.ok || guard === undefined) throw new Error('the session did not open');
    await guard.ask({ callId: 'c-1', tool: 'shell', input: { command: 'bun test' } }, signal);
    trace.steps.length = 0;
    await opened.value.handle[Symbol.asyncDispose]();
    expect(asks).toEqual(['coder:shell']);
    expect(trace.steps).toEqual(['session', 'guard', 'reviewer', 'token']);
  });

  test('refuses a session whose guard socket cannot be shared with the agent, and stops that guard', async () => {
    const { sessions, trace } = portWith(() => ({ share: () => err('operation not permitted') }));
    const opened = await sessions.port.open(requestFor('coder'), signal);
    expect(opened).toMatchObject({ ok: false, error: { code: 'error_session_guard_unavailable' } });
    expect(trace.steps).toEqual(['guard']);
    expect(trace.specs).toEqual([]);
  });
});

/**
 * Replaces the run lookup with one whose item names the commit it was seen on.
 * @param seenCommit The commit.
 * @returns The overrides.
 */
function seenOn(seenCommit: string): () => Partial<PortDependencies> {
  return () => ({
    repositoryOf: () =>
      Promise.resolve(
        ok({
          repository: { name: 'example', url: 'https://example.com/octo/example.git' },
          base,
          project: 'example',
          checks: [],
          stages: {},
          seenCommit,
        }),
      ),
  });
}

describe('the checkout of a retry', () => {
  test('opens a session of a retry from a stage past the checkout in the checkout of the run it retried', async () => {
    const retried = runIdSchema.parse('0190f5e2-7c1a-7000-8000-0000000000ff');
    const { sessions, trace } = portWith(() => ({
      repositoryOf: () =>
        Promise.resolve(
          ok({
            repository: { name: 'example', url: 'https://example.com/octo/example.git' },
            project: 'example',
            checks: [],
            stages: {},
            checkout: retried,
          }),
        ),
    }));
    await sessions.port.open(requestFor('coder'), signal);
    expect(trace.specs[0]?.slot).toBe(`/srv/slots/${retried}`);
  });

  test('puts the checkout of the run it retried back at the commit the retry starts from, before the session opens', async () => {
    const retried = runIdSchema.parse('0190f5e2-7c1a-7000-8000-0000000000ff');
    const resumeAt = 'f'.repeat(40);
    const runsRoot = mkdtempSync(join(tmpdir(), 'edgar-port-runs-'));
    const { sessions, trace } = portWith(() => ({
      runsRoot,
      repositoryOf: () =>
        Promise.resolve(
          ok({
            repository: { name: 'example', url: 'https://example.com/octo/example.git' },
            project: 'example',
            checks: [],
            stages: {},
            checkout: retried,
            resumeAt,
          }),
        ),
    }));
    await sessions.port.open(requestFor('coder'), signal);
    rmSync(runsRoot, { recursive: true, force: true });
    expect(trace.git.some((line) => line.endsWith(`reset --quiet --hard ${resumeAt}`))).toBe(true);
    expect(trace.specs[0]?.slot).toBe(`/srv/slots/${retried}`);
  });

  test('refuses a session of a retry whose checkout of the run it retried is gone, starting nothing', async () => {
    const retried = runIdSchema.parse('0190f5e2-7c1a-7000-8000-0000000000ff');
    const lost = problem(runtimeErrors, 'error_slot_lost', { run: retried, path: '/x' });
    const { sessions, trace } = portWith(() => ({
      repositoryOf: () =>
        Promise.resolve(
          ok({
            repository: { name: 'example', url: 'https://example.com/octo/example.git' },
            project: 'example',
            checks: [],
            stages: {},
            checkout: retried,
          }),
        ),
      slots: {
        create: () => Promise.resolve(err(lost)),
        check: () => Promise.resolve(err(lost)),
        remove: () => Promise.resolve(),
      },
    }));
    const opened = await sessions.port.open(requestFor('coder'), signal);
    expect(opened.ok ? undefined : opened.error.code).toBe('error_retry_checkout_gone');
    expect(trace.specs).toEqual([]);
  });
});

const pinnedSentence =
  "The code you read is commit abc1234, which was running when the problem was seen; the change itself will be made on the project's current branch, so a plan must name paths that still exist there.";

/**
 * Reads a session spec's system prompt as text.
 * @param spec The spec.
 * @returns The prefix text.
 */
function prefixText(spec: SessionSpec | undefined): string {
  return new TextDecoder().decode(spec?.prefix.bytes);
}

describe('the checkout of the commit a problem was seen on', () => {
  test('tells a session on the pinned checkout which commit it reads, by its short id', async () => {
    const { sessions, trace } = portWith(seenOn(seenFull));
    await sessions.port.open(requestFor('triage'), signal);
    expect(prefixText(trace.specs[0])).toContain(pinnedSentence);
  });

  test('tells a session nothing of a seen commit when the commit is unknown and it reads the run checkout', async () => {
    const { sessions, trace } = portWith(() => ({
      ...seenOn(seenFull)(),
      git: { run: () => Promise.resolve(ok('')) },
    }));
    await sessions.port.open(requestFor('triage'), signal);
    expect(trace.specs[0]?.slot).toBe(`/srv/slots/${runId}`);
    expect(prefixText(trace.specs[0])).not.toContain('was running when the problem was seen');
  });

  test('tells a session of a run with no seen commit nothing of one', async () => {
    const { sessions, trace } = portWith();
    await sessions.port.open(requestFor('triage'), signal);
    expect(prefixText(trace.specs[0])).not.toContain('was running when the problem was seen');
  });

  test('opens triage and the planner on one read-only checkout at the seen commit, with no shell or edit', async () => {
    const { sessions, trace } = portWith(seenOn(seenFull));
    expect((await sessions.port.open(requestFor('triage'), signal)).ok).toBe(true);
    expect((await sessions.port.open(requestFor('planner'), signal)).ok).toBe(true);
    const [first, second] = trace.specs;
    const pinned = first?.slot ?? '';
    expect(pinned.startsWith('/srv/slots/')).toBe(true);
    expect(pinned).not.toBe(`/srv/slots/${runId}`);
    expect(second?.slot).toBe(pinned);
    expect(first).toMatchObject({ access: 'read-only', tools: ['fs.read', 'fs.search'] });
    expect(JSON.stringify(first?.policy)).not.toContain('"shell"');
    expect(trace.git).toContain(`-C ${pinned} rev-parse --verify --quiet ${seenFull}^{commit}`);
    expect(trace.git).toContain(`-C ${pinned} checkout --quiet --detach ${seenFull}`);
  });

  test("opens a planning step on the pinned checkout, read-only, whichever agent the project's stages give it", async () => {
    const { sessions, trace } = portWith(seenOn(seenFull));
    await sessions.port.open({ ...requestFor('coder'), step: 'plan' }, signal);
    expect(trace.specs[0]?.slot).not.toBe(`/srv/slots/${runId}`);
    expect(trace.specs[0]).toMatchObject({ access: 'read-only' });
  });

  test('keeps the implementer on the run checkout at its base', async () => {
    const { sessions, trace } = portWith(seenOn(seenFull));
    await sessions.port.open(requestFor('coder'), signal);
    expect(trace.specs[0]).toMatchObject({
      slot: `/srv/slots/${runId}`,
      access: 'read-write',
      tools: ['fs.edit', 'fs.read', 'shell'],
    });
    expect(trace.git).toEqual([]);
  });

  test('opens triage on the run checkout with its own tools, as before, for a run with no seen commit', async () => {
    const { sessions, trace } = portWith();
    await sessions.port.open(requestFor('triage'), signal);
    expect(trace.specs[0]).toMatchObject({
      slot: `/srv/slots/${runId}`,
      tools: ['fs.read', 'fs.search', 'shell'],
    });
    expect(trace.git).toEqual([]);
  });

  test('goes on with the run checkout and logs error_seen_commit_unknown when the repository has no such commit', async () => {
    const { sessions, trace } = portWith((current) => ({
      ...seenOn(seenFull)(),
      git: {
        run: (args) => {
          current.git.push(args.join(' '));
          return Promise.resolve(
            err(
              problem(runtimeErrors, 'error_git_failed', { operation: 'rev-parse', target: 'x' }),
            ),
          );
        },
      },
    }));
    const opened = await sessions.port.open(requestFor('triage'), signal);
    expect(opened.ok).toBe(true);
    expect(trace.specs[0]).toMatchObject({
      slot: `/srv/slots/${runId}`,
      tools: ['fs.read', 'fs.search', 'shell'],
    });
    expect(trace.removed).toHaveLength(1);
    expect(trace.removed[0]).not.toBe(runId);
    expect(trace.git.some((line) => line.includes('checkout'))).toBe(false);
    const warned = trace.lines.find((line) => line.includes('"level":"warn"')) ?? '';
    expect(warned).toContain('"code":"error_seen_commit_unknown"');
    expect(warned).toContain(`"run":"${runId}"`);
  });
});
