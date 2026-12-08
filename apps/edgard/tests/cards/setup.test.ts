import { afterAll, describe, expect, test } from 'bun:test';
import { ProjectFile } from '@edgar/configuration';
import { err, ok, problem, runId, type Problem, type Result } from '@edgar/core';
import type { GitPort, HostFacts } from '@edgar/runtime';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UnitContext } from '../../src/cards/checks';
import { errors } from '../../src/error';
import { excludeLine, prepareOf, setupOf } from '../../src/cards/setup';

const root = await mkdtemp(join(tmpdir(), 'edgar-setup-'));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const slot = '/srv/slots/0195f0a0-0000-7000-8000-0000000000a1';
const launcher = '/usr/local/sbin/edgar-session-run';
const everything: HostFacts = {
  systemd: 999,
  controllers: new Set(['cgroup2', 'memory', 'pids']),
  agentUser: true,
  workerUnit: 'edgar-work.service',
};

const web = {
  folder: '/w/projects/web',
  file: ProjectFile.parse({
    project: { name: 'web' },
    repositories: [{ url: 'https://github.com/octo/web.git' }],
    setup: [
      { name: 'lancedb', run: 'make build-rust' },
      { name: 'assets', run: 'make assets' },
    ],
  }),
};

/** What a fake host was asked, in order. */
interface Asked {
  readonly log: string[];
  readonly files: string[];
  readonly logged: string[];
}

/**
 * Builds a unit context over fake effects.
 * @param codes The exit code of each launched command, in order; 0 past the end.
 * @param cached Whether a folder of the project caches is set.
 * @returns The context and what it was asked.
 */
function contextWith(
  codes: readonly number[],
  cached = true,
): { readonly context: UnitContext; readonly asked: Asked } {
  const asked: Asked = { log: [], files: [], logged: [] };
  let launched = 0;
  const context: UnitContext = {
    sessionRoot: '/srv/sessions',
    searchPath: '/usr/bin:/bin',
    registryProxyUrl: 'http://127.0.0.1:7002',
    goModCache: '/srv/cache/go/mod',
    projectCaches: cached ? join(root, 'projects') : undefined,
    effects: {
      write: (_path, text) => {
        asked.files.push(text);
        return { ok: true, value: undefined };
      },
      run: async () => 0,
      capture: async (argv) => {
        asked.log.push(`run ${argv.join(' ')}`);
        const code = codes[launched] ?? 0;
        launched += 1;
        return { code, output: code === 0 ? '' : 'error: linker cc not found\n' };
      },
    },
    secrets: [],
    facts: async () => everything,
    logger: {
      log: (level, message, fields) => {
        asked.logged.push(`${level} ${message} ${JSON.stringify(fields ?? {})}`);
      },
    },
  };
  return { context, asked };
}

const signal = new AbortController().signal;

/**
 * Builds a git port that answers each verb from a list, one answer per call, and logs every call; a verb with no answer left prints nothing.
 * @param answers The outputs of each verb, in order.
 * @returns The port and its calls.
 */
function gitWith(answers: Readonly<Record<string, readonly Result<string, Problem>[]>> = {}): {
  readonly git: GitPort;
  readonly calls: string[];
} {
  const calls: string[] = [];
  const used = new Map<string, number>();
  const git: GitPort = {
    run: async (args) => {
      calls.push(args.join(' '));
      const verb = args.find((arg) => ['status', 'ls-files', 'rev-parse'].includes(arg)) ?? '';
      const at = used.get(verb) ?? 0;
      used.set(verb, at + 1);
      return answers[verb]?.[at] ?? ok('');
    },
    exists: async () => false,
    remove: async () => undefined,
    folder: async () => ok(undefined),
    lock: (_path, work) => work(),
  };
  return { git, calls };
}

const quiet = gitWith().git;

describe('setupOf', () => {
  test("runs each setup step in a unit with the slot read-only and the project's cache writable, and says the checkout is ready", async () => {
    const { context, asked } = contextWith([]);
    expect(await setupOf(context, [web], quiet)(slot, 'web', signal)).toEqual(ok(undefined));
    const cache = join(root, 'projects', 'web');
    expect((await stat(cache)).isDirectory()).toBe(true);
    expect(asked.log).toEqual([
      `run sudo -n ${launcher} ${asked.log[0]?.split(' ')[4] ?? ''} ro ${slot} 6442450944 1024 3600 --cache ${cache} -- /bin/sh -c make build-rust`,
      `run sudo -n ${launcher} ${asked.log[1]?.split(' ')[4] ?? ''} ro ${slot} 6442450944 1024 3600 --cache ${cache} -- /bin/sh -c make assets`,
    ]);
    expect(asked.files[0]).toContain(`EDGAR_PROJECT_CACHE="${cache}"`);
    expect(asked.files[0]).toContain('HTTPS_PROXY="http://127.0.0.1:7002"');
    expect(asked.files[0]).toContain('GOMODCACHE="/srv/cache/go/mod"');
  });

  test('setup stops at the first failed step, logged with the end of its output, and fails with the step and its exit', async () => {
    const { context, asked } = contextWith([3]);
    expect(await setupOf(context, [web], quiet)(slot, 'web', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_setup_failed' },
    });
    expect(asked.log).toHaveLength(1);
    expect(asked.logged).toEqual([
      'warn project setup failed {"project":"web","step":"lancedb","code":3,"output":"error: linker cc not found"}',
    ]);
  });

  test('the output a failed step quotes is redacted and keeps its last 40 lines', async () => {
    const { context } = contextWith([1]);
    const lines = Array.from({ length: 50 }, (_line, index) => `line ${index}`);
    const loud: UnitContext = {
      ...context,
      secrets: ['hunter2-token'],
      effects: {
        ...context.effects,
        capture: async () => ({
          code: 1,
          output: [...lines, 'auth hunter2-token refused'].join('\n'),
        }),
      },
    };
    const failed = await setupOf(loud, [web], quiet)(slot, 'web', signal);
    const message = failed.ok ? '' : failed.error.message;
    expect(message).not.toContain('hunter2-token');
    expect(message).not.toContain('line 10\n');
    expect(message).toContain('line 49');
  });

  test('fails with the problem of a step the launcher refuses, and runs nothing once the signal fired', async () => {
    const refused = contextWith([64, 0]);
    expect(await setupOf(refused.context, [web], quiet)(slot, 'web', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_check_refused' },
    });
    expect(refused.asked.logged[0]).toStartWith(
      'warn project setup failed {"project":"web","step":"lancedb","reason":"error_check_refused",',
    );
    const stopped = contextWith([]);
    const controller = new AbortController();
    controller.abort();
    expect(
      await setupOf(stopped.context, [web], quiet)(slot, 'web', controller.signal),
    ).toMatchObject({
      ok: false,
      error: { code: 'error_setup_failed' },
    });
    expect(stopped.asked.log).toEqual([]);
  });

  test('runs nothing for a project with no setup steps, which is ready, and skips them with no cache folder, which is not', async () => {
    const plain = contextWith([]);
    expect(await setupOf(plain.context, [web], quiet)(slot, 'api', signal)).toEqual(ok(undefined));
    expect(plain.asked.log).toEqual([]);
    const uncached = contextWith([], false);
    expect(await setupOf(uncached.context, [web], quiet)(slot, 'web', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_setup_no_cache_folder' },
    });
    expect(uncached.asked.log).toEqual([]);
    expect(uncached.asked.logged).toEqual([
      'warn project setup skipped {"project":"web","reason":"no cache folder is set"}',
    ]);
  });
});

describe('a setup step that writes the checkout', () => {
  const api = {
    folder: '/w/projects/api',
    file: ProjectFile.parse({
      project: { name: 'api' },
      repositories: [{ url: 'https://github.com/octo/api.git' }],
      setup: [
        {
          name: 'install',
          run: 'yarn install',
          writes: 'checkout',
          timeout_seconds: 900,
          cwd: 'web',
        },
      ],
    }),
  };

  test('runs read-write with the cache mount, its own timeout and its folder', async () => {
    const { context, asked } = contextWith([]);
    const { git, calls } = gitWith();
    expect(await setupOf(context, [api], git)(slot, 'api', signal)).toEqual(ok(undefined));
    const cache = join(root, 'projects', 'api');
    expect(asked.log[0]).toEndWith(
      ` rw ${slot} 6442450944 1024 900 --cache ${cache} -- /bin/sh -c cd 'web' && yarn install`,
    );
    expect(calls).toEqual([
      `-C ${slot} status --porcelain --untracked-files=no`,
      `-C ${slot} ls-files -z --others --exclude-standard --directory`,
      `-C ${slot} status --porcelain --untracked-files=no`,
    ]);
  });

  test('fails and names the path when it changed a tracked file', async () => {
    const { context, asked } = contextWith([]);
    const { git } = gitWith({ status: [ok(''), ok(' M package.json\n')] });
    expect(await setupOf(context, [api], git)(slot, 'api', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_setup_changed_tracked_files' },
    });
    expect(asked.logged.at(-1)).toContain('"reason":"error_setup_changed_tracked_files"');
    expect(asked.logged.at(-1)).toContain('package.json');
  });

  test('fails and names the path when it put back a file a merge had changed', async () => {
    const { context, asked } = contextWith([]);
    const { git } = gitWith({ status: [ok('M  src/a.ts\n'), ok('')] });
    expect(await setupOf(context, [api], git)(slot, 'api', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_setup_changed_tracked_files' },
    });
    expect(asked.logged.at(-1)).toContain('src/a.ts');
  });

  test('after a merge that left tracked files changed, does not fail when it leaves them as they were', async () => {
    const { context } = contextWith([]);
    const merged = ok('M  src/a.ts\nUU src/b.ts\n');
    const { git } = gitWith({ status: [merged, merged] });
    expect(await setupOf(context, [api], git)(slot, 'api', signal)).toEqual(ok(undefined));
  });

  test('fails when git cannot read the checkout', async () => {
    const { context, asked } = contextWith([]);
    const broken = problem(errors, 'error_setup_exclude_unwritable', { path: 'x', reason: 'y' });
    const { git } = gitWith({ status: [err(broken)] });
    expect(await setupOf(context, [api], git)(slot, 'api', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_setup_exclude_unwritable' },
    });
    expect(asked.log).toEqual([]);
    expect(asked.logged.at(-1)).toContain('"reason":"error_setup_exclude_unwritable"');
  });

  test("files a setup step creates are not part of the run's change: each goes into the exclude file, anchored, a folder once", async () => {
    const { context } = contextWith([]);
    const exclude = join(root, 'api-git', 'info', 'exclude');
    const { git } = gitWith({
      'ls-files': [ok('node_modules/\0generated/x.txt\0')],
      'rev-parse': [ok(`${exclude}\n`)],
    });
    expect(await setupOf(context, [api], git)(slot, 'api', signal)).toEqual(ok(undefined));
    expect(await readFile(exclude, 'utf8')).toBe('/node_modules/\n/generated/x.txt\n');
  });

  test('an exclude line matches its path alone', () => {
    expect(excludeLine('a*b?[c].txt')).toBe('/a\\*b\\?\\[c].txt');
    expect(excludeLine('back\\slash')).toBe('/back\\\\slash');
    expect(excludeLine('name  ')).toBe('/name\\ \\ ');
    expect(excludeLine('two\nlines')).toBe('/two?lines');
    expect(excludeLine('#hash/!bang')).toBe('/#hash/!bang');
  });
});

describe('prepareOf', () => {
  test('readies the toolchains before it runs the setup steps, and passes on what the setup said', async () => {
    const order: string[] = [];
    const prepare = prepareOf(
      async (path, project, run) => {
        await Bun.sleep(1);
        order.push(`toolchains ${path} ${project} ${run ?? ''}`);
      },
      async (path, project) => {
        order.push(`setup ${path} ${project}`);
        return err(
          problem(errors, 'error_setup_failed', { step: 'native', code: '2', output: 'none' }),
        );
      },
    );
    const run = runId.parse(crypto.randomUUID());
    expect(await prepare(slot, 'web', signal, run)).toMatchObject({
      ok: false,
      error: { code: 'error_setup_failed' },
    });
    expect(order).toEqual([`toolchains ${slot} web ${run}`, `setup ${slot} web`]);
  });
});
