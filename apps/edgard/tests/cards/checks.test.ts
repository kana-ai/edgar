import { afterAll, describe, expect, test } from 'bun:test';
import { err, ok, problem, runId as runIdSchema, type Problem, type Result } from '@edgar/core';
import {
  errors as runtimeErrors,
  scriptsFolder,
  type GitPort,
  type HostFacts,
  type Slots,
} from '@edgar/runtime';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { errors } from '../../src/error';
import type { CheckoutContext } from '../../src/cards/checkout';
import {
  baselineOf,
  checksOf,
  onBaseOf,
  outputTail,
  type ChecksContext,
} from '../../src/cards/checks';

/** The part of the changes file these tests read: the recorded paths. */
const Recorded = z.object({ files: z.array(z.object({ path: z.string() })) });

const root = await mkdtemp(join(tmpdir(), 'edgar-checks-'));

afterAll(async () => {
  if (existsSync(scriptsFolder(slot.path))) await chmod(scriptsFolder(slot.path), 0o755);
  await rm(root, { recursive: true, force: true });
});

const run = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000a1');
const base = 'b'.repeat(40);
const slot = { path: join(root, 'slots', run), base };
const sessionRoot = '/srv/sessions';
const launcher = '/usr/local/sbin/edgar-session-run';
const check = { name: 'unit', run: 'bun test' };
const everything: HostFacts = {
  systemd: 999,
  controllers: new Set(['cgroup2', 'memory', 'pids']),
  agentUser: true,
  workerUnit: 'edgar-work.service',
};

const diff = [
  'diff --git a/src/fix.ts b/src/fix.ts',
  '--- a/src/fix.ts',
  '+++ b/src/fix.ts',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  'diff --git a/tests/fix.test.ts b/tests/fix.test.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/tests/fix.test.ts',
  '@@ -0,0 +1 @@',
  "+test('fix', () => {});",
  '',
].join('\n');

/** What a fake host was asked, in order. */
interface Asked {
  readonly log: string[];
  readonly files: Map<string, string>;
}

/**
 * Builds the checks context over fake effects, git and slots.
 * @param overrides The run effect, the host facts, the write effect and the git answer that differ.
 * @returns The context and what it was asked.
 */
function contextWith(
  overrides: {
    readonly run?: (argv: readonly string[]) => Promise<number>;
    readonly output?: string;
    readonly facts?: HostFacts;
    readonly write?: Result<void, string>;
    readonly diff?: Result<string, Problem>;
    readonly goModCache?: string;
    readonly projectCaches?: string;
    readonly scripts?: string;
  } = {},
): { readonly context: ChecksContext; readonly asked: Asked } {
  const asked: Asked = { log: [], files: new Map() };
  const git: GitPort = {
    run: async (args) => {
      asked.log.push(`git ${args.find((arg) => arg === 'add' || arg === 'diff') ?? ''}`);
      return args.includes('diff') ? (overrides.diff ?? ok(diff)) : ok('');
    },
    exists: async () => false,
    remove: async () => undefined,
    folder: async () => ok(undefined),
    lock: (_path, work) => work(),
  };
  const slots: Slots = {
    create: async (runId, repository, at) => {
      const path = join(root, 'copies', runId);
      await mkdir(path, { recursive: true });
      asked.log.push(`create ${repository.name} ${at ?? ''}`);
      return ok({ runId, path });
    },
    check: async (runId) => ok({ runId, path: slot.path }),
    remove: async (runId) => {
      asked.log.push(`remove ${runId}`);
    },
    fetchMirror: async () => ok(''),
  };
  const checkout: CheckoutContext = {
    slots,
    git,
    repositoryOf: async () =>
      ok({
        repository: { name: 'octo/web', url: 'https://github.com/octo/web.git' },
        project: 'web',
      }),
    runsRoot: join(root, 'runs'),
  };
  const context: ChecksContext = {
    sessionRoot,
    searchPath: '/opt/edgar/bin:/usr/bin:/bin',
    registryProxyUrl: 'http://127.0.0.1:7002',
    goModCache: overrides.goModCache,
    projectCaches: overrides.projectCaches,
    scripts: overrides.scripts,
    effects: {
      write: (path, text) => {
        asked.log.push(`write ${path}`);
        asked.files.set(path, text);
        return overrides.write ?? ok(undefined);
      },
      run: (argv) => {
        asked.log.push(`run ${argv.join(' ')}`);
        return overrides.run === undefined ? Promise.resolve(0) : overrides.run(argv);
      },
      capture: async (argv) => {
        asked.log.push(`run ${argv.join(' ')}`);
        const code = overrides.run === undefined ? 0 : await overrides.run(argv);
        return { code, output: overrides.output ?? '' };
      },
    },
    secrets: ['hunter2-secret-value'],
    facts: async () => overrides.facts ?? everything,
    checkout,
    logger: { log: () => undefined },
  };
  return { context, asked };
}

const signal = new AbortController().signal;

describe('the checks port', () => {
  test('runs a check through the launcher in a session unit on the slot, with no model token', async () => {
    const { context, asked } = contextWith();
    expect(await checksOf(context)(slot)(check, signal)).toEqual({
      ok: true,
      value: { exitCode: 0, timedOut: false, seconds: 0 },
    });
    const ran = asked.log.find((line) => line.startsWith('run '));
    expect(ran?.startsWith(`run sudo -n ${launcher} `)).toBe(true);
    expect(ran?.endsWith(` rw ${slot.path} 6442450944 1024 3600 -- /bin/sh -c bun test`)).toBe(
      true,
    );
    const [path, text] = [...asked.files][0] ?? ['', ''];
    expect(path.startsWith(`${sessionRoot}/`) && path.endsWith('.env')).toBe(true);
    expect(text).toContain(`HOME="${slot.path}/.git/edgar-home"`);
    expect(text).toContain(`PATH="${slot.path}/.git/edgar-home/bin:/opt/edgar/bin:/usr/bin:/bin"`);
    expect(text).not.toContain('API_KEY');
    expect(text).toContain('HTTPS_PROXY="http://127.0.0.1:7002"');
    expect(text).toContain('GOPROXY="https://proxy.golang.org,off"');
    expect(text).toContain(`GIT_CONFIG_VALUE_0="${slot.path}"`);
  });

  test('puts read-only copies of the workspace scripts first on PATH, before the toolchains', async () => {
    const scripts = join(root, 'workspace', 'bin');
    await mkdir(scripts, { recursive: true });
    await mkdir(join(slot.path, '.git'), { recursive: true });
    await writeFile(join(scripts, 'qa-tests'), '#!/bin/sh\n');
    await writeFile(join(scripts, '.env'), 'EXAMPLE_TOKEN=acme\n');
    const { context, asked } = contextWith({ scripts });
    expect(await checksOf(context)(slot)(check, signal)).toMatchObject({ ok: true });
    const [, text] = [...asked.files][0] ?? ['', ''];
    expect(text).toContain(
      `PATH="${slot.path}/.git/edgar-scripts:${slot.path}/.git/edgar-home/bin:/opt/edgar/bin:/usr/bin:/bin"`,
    );
    expect(text).not.toContain(scripts);
    expect(await readdir(scriptsFolder(slot.path))).toEqual(['qa-tests']);
  });

  test('runs no check when the workspace scripts cannot be copied', async () => {
    const { context, asked } = contextWith({ scripts: join(root, 'workspace', 'absent') });
    expect(await checksOf(context)(slot)(check, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_check_scripts_unreadable' },
    });
    expect(asked.log.some((line) => line.startsWith('run '))).toBe(false);
  });

  test('gives Go only the module cache Edgar filled on the host, with no fetch and no toolchain switch', async () => {
    const { context, asked } = contextWith({ goModCache: '/srv/cache/go/mod' });
    await checksOf(context)(slot)(check, signal);
    const [, text] = [...asked.files][0] ?? ['', ''];
    expect(text).toContain('GOMODCACHE="/srv/cache/go/mod"');
    expect(text).toContain('GOPROXY="off"');
    expect(text).toContain('GOTOOLCHAIN="local"');
    expect(text).toContain('GOFLAGS="-mod=mod -buildvcs=false"');
  });

  test("gives a check its project's cache folder to read, and the slot to write", async () => {
    const { context, asked } = contextWith({ projectCaches: '/srv/cache/projects' });
    await checksOf(context)(slot)(check, signal);
    const [, text] = [...asked.files][0] ?? ['', ''];
    expect(text).toContain('EDGAR_PROJECT_CACHE="/srv/cache/projects/web"');
    const ran = asked.log.find((line) => line.startsWith('run '));
    expect(ran).toContain(` rw ${slot.path} 6442450944 1024 3600 -- `);
    expect(ran).not.toContain('--cache');
  });

  test('runs a check in its folder for at most its timeout, and calls a check stopped at that limit timed out', async () => {
    const { context, asked } = contextWith({
      run: async () => {
        await Bun.sleep(1100);
        return 1;
      },
    });
    const scoped = { ...check, timeoutSeconds: 1, cwd: 'web' };
    const exit = await checksOf(context)(slot)(scoped, signal);
    const ran = asked.log.find((line) => line.startsWith('run ')) ?? '';
    expect(ran.endsWith(` 1024 1 -- /bin/sh -c cd 'web' && bun test`)).toBe(true);
    expect(exit).toMatchObject({ ok: true, value: { exitCode: 1, timedOut: true } });
  });

  test("answers a check's own exit code", async () => {
    const { context } = contextWith({ run: async () => 3 });
    expect(await checksOf(context)(slot)(check, signal)).toEqual({
      ok: true,
      value: { exitCode: 3, timedOut: false, seconds: 0 },
    });
  });

  test("keeps the redacted end of a failed check's output, and none of a passing one", async () => {
    const lines = Array.from({ length: 80 }, (_, index) => `line ${index + 1}`);
    const output = [...lines, 'token hunter2-secret-value and ghp_' + 'a'.repeat(36), ''].join(
      '\n',
    );
    const failed = contextWith({ run: async () => 1, output });
    const exit = await checksOf(failed.context)(slot)(check, signal);
    expect(exit).toEqual({
      ok: true,
      value: {
        exitCode: 1,
        timedOut: false,
        output: [...lines.slice(-59), 'token [redacted] and [redacted]'].join('\n'),
        seconds: 0,
      },
    });
    const passed = contextWith({ output });
    expect(await checksOf(passed.context)(slot)(check, signal)).toEqual({
      ok: true,
      value: { exitCode: 0, timedOut: false, seconds: 0 },
    });
  });

  test('tells a busy agent pool and a refused launch from a failed check', async () => {
    const busy = contextWith({ run: async () => 75 });
    expect(await checksOf(busy.context)(slot)(check, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_check_busy' },
    });
    const refused = contextWith({ run: async () => 64 });
    expect(await checksOf(refused.context)(slot)(check, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_check_refused' },
    });
  });

  test('refuses a host that cannot enforce the unit, and an environment file it cannot write', async () => {
    const weak = contextWith({ facts: { ...everything, agentUser: false } });
    expect(await checksOf(weak.context)(slot)(check, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_sandbox_unenforceable' },
    });
    expect(weak.asked.log.some((line) => line.startsWith('run '))).toBe(false);
    const unwritable = contextWith({ write: err('read-only file system') });
    expect(await checksOf(unwritable.context)(slot)(check, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_session_environment_unwritable' },
    });
  });

  test('stops the unit when the step is aborted, and calls it timed out', async () => {
    const controller = new AbortController();
    const { context, asked } = contextWith({
      run: (argv) => {
        if (argv.includes('stop')) return Promise.resolve(0);
        controller.abort();
        return new Promise<number>(() => undefined);
      },
    });
    expect(await checksOf(context)(slot)(check, controller.signal)).toEqual({
      ok: true,
      value: { exitCode: null, timedOut: true, seconds: 0 },
    });
    expect(asked.log.at(-1)?.startsWith(`run sudo -n ${launcher} stop `)).toBe(true);
  });

  test('records the changed paths once, before the first check of a verify', async () => {
    const { context, asked } = contextWith();
    const runCheck = checksOf(context)(slot);
    await runCheck(check, signal);
    await runCheck({ name: 'lint', run: 'bun lint' }, signal);
    expect(asked.log.filter((line) => line === 'git diff')).toHaveLength(1);
    expect(asked.log.indexOf('git diff')).toBeLessThan(
      asked.log.findIndex((line) => line.startsWith('run ')),
    );
    const recorded = Recorded.parse(
      JSON.parse(await readFile(join(root, 'runs', run, 'changes.json'), 'utf8')),
    );
    expect(recorded.files.map((file) => file.path)).toEqual(['src/fix.ts', 'tests/fix.test.ts']);
  });

  test('tells a check which paths the change touched, one per line', async () => {
    const { context, asked } = contextWith();
    await checksOf(context)(slot)(check, signal);
    const [, text] = [...asked.files][0] ?? ['', ''];
    expect(text).toContain('EDGAR_CHANGED_PATHS="src/fix.ts\ntests/fix.test.ts"');
  });

  test('runs no check when the changes could not be recorded', async () => {
    const failed = problem(runtimeErrors, 'error_git_failed', { operation: 'diff', target: '.' });
    const { context, asked } = contextWith({ diff: err(failed) });
    expect(await checksOf(context)(slot)(check, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_git_failed' },
    });
    expect(asked.log.some((line) => line.startsWith('run '))).toBe(false);
  });
});

describe('outputTail', () => {
  test('keeps at most 8 KiB, cut at a character boundary', () => {
    const tail = outputTail('€'.repeat(4000), []);
    expect(Buffer.byteLength(tail, 'utf8')).toBeLessThanOrEqual(8192);
    expect(tail).toBe('€'.repeat(2730));
  });
});

describe('the base check port', () => {
  test("runs the check on a copy at the base commit without the change's files, then removes the copy", async () => {
    await mkdir(join(slot.path, 'tests'), { recursive: true });
    await writeFile(join(slot.path, 'tests', 'fix.test.ts'), "test('fix', () => {});\n");
    const { context, asked } = contextWith({ run: async () => 1 });
    const check = { name: 'lint', run: 'make lint' };
    expect(await baselineOf(context)(slot)(check, signal)).toMatchObject({
      ok: true,
      value: { exitCode: 1, timedOut: false },
    });
    const removed = asked.log.at(-1) ?? '';
    const copy = join(root, 'copies', removed.replace('remove ', ''));
    expect(asked.log).toContain(`create octo/web ${base}`);
    expect(asked.log.find((line) => line.startsWith('run '))).toContain(` rw ${copy} `);
    expect(await Bun.file(join(copy, 'tests', 'fix.test.ts')).exists()).toBe(false);
    const [, text] = [...asked.files][0] ?? ['', ''];
    expect(text).not.toContain('EDGAR_CHANGED_PATHS');
  });
});

describe('the base proof port', () => {
  test("runs the test on a copy at the base commit with only the change's test files, then removes the copy", async () => {
    await mkdir(join(slot.path, 'src'), { recursive: true });
    await mkdir(join(slot.path, 'tests'), { recursive: true });
    await writeFile(join(slot.path, 'src', 'fix.ts'), 'new\n');
    await writeFile(join(slot.path, 'tests', 'fix.test.ts'), "test('fix', () => {});\n");
    const made = contextWith({ run: async () => 1 });
    const { asked } = made;
    const prepared: string[] = [];
    const context = {
      ...made.context,
      checkout: {
        ...made.context.checkout,
        prepare: async (path: string, project: string): Promise<Result<void, Problem>> => {
          prepared.push(`${path} ${project}`);
          return ok(undefined);
        },
      },
    };
    const test = { name: 'fix', run: 'bun test tests/fix.test.ts' };
    expect(await onBaseOf(context)(slot, test, signal)).toEqual({
      ok: true,
      value: { exitCode: 1, timedOut: false, seconds: 0 },
    });
    const created = asked.log.findIndex((line) => line === `create octo/web ${base}`);
    const ran = asked.log.find((line) => line.startsWith('run '));
    const removed = asked.log.at(-1) ?? '';
    const copy = join(root, 'copies', removed.replace('remove ', ''));
    expect(created).toBeGreaterThanOrEqual(0);
    expect(ran).toContain(` rw ${copy} `);
    expect(prepared).toEqual([`${copy} web`]);
    expect(await readFile(join(copy, 'tests', 'fix.test.ts'), 'utf8')).toBe(
      "test('fix', () => {});\n",
    );
    expect(await Bun.file(join(copy, 'src', 'fix.ts')).exists()).toBe(false);
  });

  test('runs no test on a copy whose setup did not finish, so a broken copy never proves a fix, and still removes it', async () => {
    const made = contextWith({ run: async () => 1 });
    const { asked } = made;
    const context = {
      ...made.context,
      checkout: {
        ...made.context.checkout,
        prepare: async () =>
          err(problem(errors, 'error_setup_failed', { step: 'native', code: '2', output: 'none' })),
      },
    };
    expect(await onBaseOf(context)(slot, { name: 'fix', run: 'bun test' }, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_base_setup_failed' },
    });
    expect(asked.log.some((line) => line.startsWith('run '))).toBe(false);
    expect(asked.log.at(-1)?.startsWith('remove ')).toBe(true);
  });

  test('refuses to copy a test file through a folder the base commit holds as a link, and writes nothing outside', async () => {
    await mkdir(join(slot.path, 'tests'), { recursive: true });
    await writeFile(join(slot.path, 'tests', 'fix.test.ts'), "test('fix', () => {});\n");
    const away = join(root, 'away');
    await mkdir(away, { recursive: true });
    const made = contextWith();
    const slots: Slots = {
      ...made.context.checkout.slots,
      create: async (runId, repository, at) => {
        const created = await made.context.checkout.slots.create(runId, repository, at);
        if (created.ok) await symlink(away, join(created.value.path, 'tests'));
        return created;
      },
    };
    const context = { ...made.context, checkout: { ...made.context.checkout, slots } };
    expect(await onBaseOf(context)(slot, check, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_path_outside' },
    });
    expect(await readdir(away)).toEqual([]);
  });

  test('refuses a slot that is not a run checkout', async () => {
    const { context } = contextWith();
    expect(
      await onBaseOf(context)({ path: join(root, 'elsewhere'), base }, check, signal),
    ).toMatchObject({
      ok: false,
      error: { code: 'error_checkout_path_refused' },
    });
  });
});
