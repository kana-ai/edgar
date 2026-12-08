import { describe, expect, test } from 'bun:test';
import { anthropic } from '@edgar/extension-anthropic';
import { openai } from '@edgar/extension-openai';
import {
  agentName,
  err,
  microUsd,
  ok,
  runId as runIdSchema,
  sessionId as sessionIdSchema,
  stepId as stepIdSchema,
} from '@edgar/core';
import { buildPrefix, type SessionSpec } from '@edgar/runtime';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostEffects, runtimeHost, type HostEffects } from '../../src/sessions/host';
import { policyOf } from '../../src/sessions/guard';

const sessionId = sessionIdSchema.parse('5f0e2d1c-3b4a-4968-8776-655443322110');
const token = 'sentinel-session-token';
const moduleToken = 'sentinel-module-token';
const spec: SessionSpec = {
  sessionId,
  runId: runIdSchema.parse('0b9f3c1e-7a4d-4c2b-9e8f-1a2b3c4d5e6f'),
  stepId: stepIdSchema.parse('9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'),
  parent: null,
  agent: { name: agentName.parse('coder'), model: 'sonnet', definitionSha256: '0'.repeat(64) },
  access: 'read-only',
  prefix: buildPrefix({ instructions: 'Code.', skills: [], tools: [], facts: {} }),
  tools: ['fs.read'],
  policy: policyOf(['fs.read']),
  slot: '/srv/slots/one',
  guardSocket: '/srv/sessions/one.sock',
  budget: { sessionCapMicroUsd: microUsd.parse(100), runCapMicroUsd: null },
  deadline: new Date('2026-12-01T00:00:00Z'),
  resume: false,
};
const allProperties = {
  systemd: 999,
  controllers: new Set(['cgroup2', 'memory', 'pids']),
  agentUser: true,
  workerUnit: 'edgar-work.service',
};

/**
 * Builds a host over fake effects that log what they were asked, in order.
 * @param overrides Effects to replace.
 * @param caches The folder of the project caches, the slot environment variables of each run, the Go module cache and whether the Go module server runs, if any.
 * @returns The host and the effect log.
 */
function hostWith(
  overrides: Partial<HostEffects> = {},
  caches: {
    readonly projectCaches?: string;
    readonly variables?: (run: string) => Readonly<Record<string, string>>;
    readonly goModCache?: string;
    readonly goModuleServer?: boolean;
  } = {},
): {
  readonly host: ReturnType<typeof runtimeHost>;
  readonly steps: string[];
  readonly files: Map<string, string>;
} {
  const steps: string[] = [];
  const files = new Map<string, string>();
  const handle = {
    lines: (async function* () {})(),
    stderr: Promise.resolve(''),
    exited: Promise.resolve(0),
    kill: () => {
      steps.push('kill');
      return Promise.resolve();
    },
  };
  const effects: HostEffects = {
    write: (path, text) => {
      steps.push(`write ${path}`);
      files.set(path, text);
      return ok(undefined);
    },
    share: (path, text) => {
      steps.push(`share ${path}`);
      files.set(path, text);
      return ok(undefined);
    },
    spawn: (_runtime, argv) => {
      steps.push(`spawn ${argv.join(' ')}`);
      return ok(handle);
    },
    pipe: (argv) => {
      steps.push(`pipe ${argv.join(' ')}`);
      return ok({
        stdin: new WritableStream<Uint8Array>(),
        stdout: new ReadableStream<Uint8Array>(),
        exited: Promise.resolve(0),
        kill: handle.kill,
      });
    },
    run: (argv) => {
      steps.push(`run ${argv.join(' ')}`);
      return Promise.resolve(0);
    },
    capture: (argv) => {
      steps.push(`capture ${argv.join(' ')}`);
      return Promise.resolve({ code: 0, output: '' });
    },
    read: (argv) => {
      steps.push(`read ${argv.join(' ')}`);
      return Promise.resolve(ok('claude 9.9.9\n'));
    },
    ...overrides,
  };
  const host = runtimeHost(
    {
      proxy: {
        tokenOf: (id) => (id === sessionId ? token : undefined),
        moduleTokenOf: (id) => (id === sessionId ? moduleToken : undefined),
        providers: [anthropic, openai],
        baseUrl: (provider) => `http://127.0.0.1:7001${provider.base}`,
      },
      facts: allProperties,
      sessionRoot: '/srv/sessions',
      searchPath: '/opt/runtimes/bin:/usr/bin:/bin',
      registryProxyUrl: 'http://127.0.0.1:7002',
      limits: { memoryMaxBytes: 1_000_000, tasksMax: 64, runtimeMaxSeconds: 3_600 },
      cli: ['/usr/local/bin/edgar'],
      effects,
      variables: () => ({}),
      resume: () => Promise.resolve(ok({})),
      ...caches,
    },
    { name: 'claude-code', environment: { RUNTIME_HOME: '/var/tmp', EDGAR_AUTOMATED: 'no' } },
  );
  return { host, steps, files };
}

const launcherArgv = `sudo -n /usr/local/sbin/edgar-session-run ${sessionId} ro /srv/slots/one 1000000 64 3600 -- claude -p`;
const envPath = `/srv/sessions/${sessionId}.env`;

/** The shared writes of the session home's two login profiles, after the environment file. */
const profileWrites = ['.profile', '.bash_profile'].map(
  (name) => `share /srv/slots/one/.git/edgar-home/${name}`,
);

describe('runtimeHost processes', () => {
  test("names the session's project cache folder, which it only reads, as EDGAR_PROJECT_CACHE", () => {
    const { host, steps, files } = hostWith({}, { projectCaches: '/srv/cache/projects' });
    const launched = host.processes({ ...spec, project: 'web' }).launch(['claude', '-p']);
    expect(launched.ok).toBe(true);
    expect(files.get(envPath)).toContain('EDGAR_PROJECT_CACHE="/srv/cache/projects/web"\n');
    expect(steps).toEqual([`write ${envPath}`, ...profileWrites, `spawn ${launcherArgv}`]);
    const none = hostWith();
    none.host.processes({ ...spec, project: 'web' }).launch(['claude', '-p']);
    expect(none.files.get(envPath)).not.toContain('EDGAR_PROJECT_CACHE');
  });

  test("points a session's go at the Go module server under its own module token, with the slot's private modules kept from the Go proxy and its checksum database", async () => {
    const slot = await mkdtemp(join(tmpdir(), 'edgar-host-go-'));
    await mkdir(join(slot, '.git'), { recursive: true });
    await writeFile(join(slot, '.git', 'edgar-go-private'), 'github.com/acme/go-lancedb\n');
    const { host, files } = hostWith({}, { goModCache: '/srv/cache/go/mod', goModuleServer: true });
    const launched = host.processes({ ...spec, slot }).launch(['claude', '-p']);
    await rm(slot, { recursive: true, force: true });
    expect(launched.ok).toBe(true);
    const written = files.get(envPath) ?? '';
    expect(written).toContain(`GOPROXY="http://127.0.0.1:7001/modules/${moduleToken}/go"\n`);
    expect(written).not.toContain(`/modules/${token}/`);
    expect(written).toContain('GOPRIVATE="github.com/acme/go-lancedb"\n');
    expect(written).toContain('GONOPROXY="github.com/acme/go-lancedb"\n');
    expect(written).toContain('GONOSUMDB="github.com/acme/go-lancedb"\n');
    const offline = hostWith({}, { goModCache: '/srv/cache/go/mod' });
    offline.host.processes(spec).launch(['claude', '-p']);
    expect(offline.files.get(envPath)).toContain('GOPROXY="off"\n');
  });

  test("gives a session its run's slot environment under its own variables, which the environment never replaces", () => {
    const variables = (run: string) =>
      run === spec.runId
        ? { API_URL: 'http://127.0.0.1:3001', PATH: '/tmp/evil', ANTHROPIC_API_KEY: 'stolen' }
        : {};
    const { host, files } = hostWith({}, { variables });
    expect(host.processes(spec).launch(['claude', '-p']).ok).toBe(true);
    const written = files.get(envPath) ?? '';
    expect(written).toContain('API_URL="http://127.0.0.1:3001"\n');
    expect(written).toContain(`ANTHROPIC_API_KEY="${token}"`);
    expect(written).not.toContain('stolen');
    expect(written).not.toContain('/tmp/evil');
  });

  test("gives a session its runtime's fixed variables, under EDGAR's own", () => {
    const { host, files } = hostWith();
    expect(host.processes(spec).launch(['claude', '-p']).ok).toBe(true);
    const written = files.get(envPath) ?? '';
    expect(written).toContain('RUNTIME_HOME="/var/tmp"\n');
    expect(written).toContain('EDGAR_AUTOMATED="1"\n');
  });

  test('writes the environment file before it spawns the launcher, and kills through the launcher', async () => {
    const { host, steps, files } = hostWith();
    const launched = host.processes(spec).launch(['claude', '-p']);
    expect(launched.ok).toBe(true);
    expect(steps).toEqual([`write ${envPath}`, ...profileWrites, `spawn ${launcherArgv}`]);
    expect(files.get(envPath)).toContain(`ANTHROPIC_API_KEY="${token}"`);
    expect(files.get(envPath)).toContain('ANTHROPIC_BASE_URL="http://127.0.0.1:7001/anthropic"');
    expect(files.get(envPath)).toContain(
      'PATH="/srv/slots/one/.git/edgar-home/bin:/opt/runtimes/bin:/usr/bin:/bin"\n',
    );
    expect(files.get(envPath)).toContain('HTTPS_PROXY="http://127.0.0.1:7002"');
    if (launched.ok) await launched.value.kill();
    expect(steps.slice(4)).toEqual([
      'kill',
      `run sudo -n /usr/local/sbin/edgar-session-run stop ${sessionId}`,
    ]);
  });

  test("writes the session home's login profiles, which set PATH back to the session's own after a login shell's system profile replaced it", () => {
    const { host, files } = hostWith();
    expect(host.processes(spec).launch(['claude', '-p']).ok).toBe(true);
    const path = `'/srv/slots/one/.git/edgar-home/bin:/opt/runtimes/bin:/usr/bin:/bin'`;
    for (const name of ['.profile', '.bash_profile'])
      expect(files.get(`/srv/slots/one/.git/edgar-home/${name}`)).toBe(
        `PATH=${path}\nexport PATH\n`,
      );
  });

  test('starts nothing when a login profile cannot be written', () => {
    const { host, steps } = hostWith({
      share: (path) =>
        path.endsWith('.bash_profile') ? err('read-only file system') : ok(undefined),
    });
    const launched = host.processes(spec).launch(['claude', '-p']);
    expect(launched.ok ? undefined : launched.error.code).toBe(
      'error_session_environment_unwritable',
    );
    expect(steps.some((step) => step.startsWith('spawn'))).toBe(false);
  });

  test('spawns nothing when the environment file cannot be written', () => {
    const { host, steps } = hostWith({ write: () => err('read-only file system') });
    const launched = host.processes(spec).launch(['claude', '-p']);
    expect(launched.ok ? undefined : launched.error.code).toBe(
      'error_session_environment_unwritable',
    );
    expect(steps).toEqual([]);
  });

  test('refuses a session whose token was revoked', () => {
    const { host, steps } = hostWith();
    const launched = host
      .processes({
        ...spec,
        sessionId: sessionIdSchema.parse('11111111-2222-4333-8444-555555555555'),
      })
      .launch(['claude']);
    expect(launched.ok ? undefined : launched.error.code).toBe('error_session_closed');
    expect(steps).toEqual([]);
  });

  test('keeps the token out of the launcher argv', () => {
    const { host, steps } = hostWith();
    host.processes(spec).launch(['claude', '-p']);
    expect(steps.filter((step) => !step.startsWith('write')).join('\n')).not.toContain(token);
  });
});

describe('runtimeHost never_edit paths', () => {
  test("makes each never_edit path that exists in the slot read-only in the session's unit, and nothing else", async () => {
    const slot = await mkdtemp(join(tmpdir(), 'edgar-slot-'));
    await writeFile(join(slot, 'CLAUDE.md'), 'Rules.');
    await mkdir(join(slot, 'certs'));
    await writeFile(join(slot, 'certs', 'key.pem'), 'key');
    const { host, steps } = hostWith();
    const launched = host.processes({ ...spec, slot, neverEdit: ['certs/key.pem', 'secrets/**'] });
    expect(launched.launch(['claude', '-p']).ok).toBe(true);
    const unlisted = hostWith();
    unlisted.host.processes({ ...spec, slot }).launch(['claude', '-p']);
    await rm(slot, { recursive: true });
    expect(steps.at(-1)).toContain(` 3600 --read-only ${slot}/certs/key.pem -- claude -p`);
    expect(steps.at(-1)).not.toContain(`${slot}/CLAUDE.md`);
    expect(unlisted.steps.at(-1)).not.toContain('--read-only');
  });

  test('starts nothing when the never_edit paths of the slot cannot be read', () => {
    const { host, steps } = hostWith();
    const slot = join(tmpdir(), 'edgar-no-such-slot');
    const launched = host.processes({ ...spec, slot, neverEdit: ['certs/**'] }).launch(['claude']);
    expect(launched.ok ? undefined : launched.error.code).toBe('error_sandbox_invalid');
    expect(steps).toEqual([]);
  });
});

describe('runtimeHost spawn', () => {
  test('writes the environment file before it pipes the launcher, and kill runs the stop argv', async () => {
    const { host, steps, files } = hostWith();
    const piped = host.spawn(spec, ['claude', '-p']);
    expect(steps).toEqual([`write ${envPath}`, ...profileWrites, `pipe ${launcherArgv}`]);
    expect(files.get(envPath)).toContain(`OPENAI_API_KEY="${token}"`);
    if (piped.ok) await piped.value.kill();
    expect(steps.slice(4)).toEqual([
      'kill',
      `run sudo -n /usr/local/sbin/edgar-session-run stop ${sessionId}`,
    ]);
  });

  test('pipes nothing when the environment file cannot be written', () => {
    const { host, steps } = hostWith({ write: () => err('no space left') });
    const piped = host.spawn(spec, ['claude']);
    expect(piped.ok ? undefined : piped.error.code).toBe('error_session_environment_unwritable');
    expect(steps).toEqual([]);
  });

  test('refuses a unit the host cannot enforce', () => {
    const { host } = hostWith();
    const weak = runtimeHost(
      {
        proxy: {
          tokenOf: () => token,
          moduleTokenOf: () => moduleToken,
          providers: [],
          baseUrl: () => 'http://127.0.0.1:7001',
        },
        facts: { ...allProperties, agentUser: false },
        sessionRoot: '/srv/sessions',
        searchPath: '/opt/runtimes/bin:/usr/bin:/bin',
        registryProxyUrl: 'http://127.0.0.1:7002',
        limits: { memoryMaxBytes: 1, tasksMax: 1, runtimeMaxSeconds: 1 },
        cli: ['edgar'],
        effects: hostEffects,
        variables: () => ({}),
        resume: () => Promise.resolve(ok({})),
      },
      { name: 'claude-sdk' },
    );
    expect(host.spawn(spec, ['claude']).ok).toBe(true);
    const piped = weak.spawn(spec, ['claude']);
    expect(piped.ok ? undefined : piped.error.code).toBe('error_sandbox_unenforceable');
  });
});

describe('runtimeHost commands', () => {
  test('hooks the guard through the edgar CLI on the session socket, started outside the checkout', () => {
    expect(hostWith().host.guardCommand('/srv/sessions/one.sock')).toEqual([
      '/usr/bin/env',
      '-C',
      '/',
      '/usr/local/bin/edgar',
      'guard',
      '--socket',
      '/srv/sessions/one.sock',
    ]);
  });

  test('serves the session tools through the edgar CLI on the session socket', () => {
    expect(hostWith().host.toolsCommand('/srv/sessions/one.sock')).toEqual([
      '/usr/bin/env',
      '-C',
      '/',
      '/usr/local/bin/edgar',
      'tools',
      '--socket',
      '/srv/sessions/one.sock',
    ]);
  });

  test('reads a binary version through the runner', async () => {
    const { host, steps } = hostWith();
    expect(await host.binaryVersion('claude')).toEqual(ok('claude 9.9.9\n'));
    expect(steps).toEqual(['read claude --version']);
  });

  test('reports a binary that does not answer with error_session_version_unreadable', async () => {
    const { host } = hostWith({ read: () => Promise.resolve(err('exited 127')) });
    const version = await host.binaryVersion('claude');
    expect(version.ok ? undefined : version.error.code).toBe('error_session_version_unreadable');
  });

  test("hands out the proxy base URL of a runtime's model provider", () => {
    expect(hostWith().host.proxyBaseUrl(openai)).toBe('http://127.0.0.1:7001/openai/v1');
  });
});

describe('hostEffects.write', () => {
  test('writes a new file at mode 600, replacing a looser one', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'edgard-env-'));
    const path = join(folder, 'session.env');
    await writeFile(path, 'OLD=1\n', { mode: 0o644 });
    expect(hostEffects.write(path, 'NEW="1"\n')).toEqual(ok(undefined));
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readFile(path, 'utf8')).toBe('NEW="1"\n');
    await rm(folder, { recursive: true });
  });
});
