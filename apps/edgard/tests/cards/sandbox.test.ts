import {
  err,
  ok,
  problem,
  runId as runIdSchema,
  type Problem,
  type Result,
  type SandboxProgram,
} from '@edgar/core';
import type { GitPort, HostFacts, Slots } from '@edgar/runtime';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChecksContext } from '../../src/cards/checks';
import { sandboxOf } from '../../src/cards/sandbox';
import { errors } from '../../src/error';

const root = await mkdtemp(join(tmpdir(), 'edgar-sandbox-'));

afterAll(() => rm(root, { recursive: true, force: true }));

const run = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000a1');
const base = 'b'.repeat(40);
const slot = { path: join(root, 'slots', run), base };
const signal = new AbortController().signal;

const host: HostFacts = {
  systemd: 999,
  controllers: new Set(['cgroup2', 'memory', 'pids']),
  agentUser: true,
  workerUnit: 'edgar-work.service',
};

const program: SandboxProgram = {
  name: 'look',
  copy: 'change',
  network: 'none',
  interpreter: ['node'],
  main: 'look.mjs',
  files: [
    { name: 'look.mjs', contents: 'export {};\n' },
    { name: 'pages.json', contents: '[]\n' },
  ],
  arguments: ['--port', '4000'],
  timeoutSeconds: 120,
};

/** What a fake host answers with, where it differs. */
interface Overrides {
  readonly unit?: (output: string, argv: readonly string[]) => Promise<number>;
  readonly prepare?: (path: string) => Promise<boolean>;
  readonly git?: (args: readonly string[]) => Result<string, Problem>;
  readonly facts?: HostFacts;
  readonly remove?: () => Promise<void>;
}

/**
 * Builds a checks context over fakes that make real folders, so a program's files and output are real.
 * @param overrides What the fake host answers with.
 * @returns The context and what it was asked, in order.
 */
function worldWith(overrides: Overrides = {}) {
  const asked: string[] = [];
  let text = '';
  const git: GitPort = {
    run: async (args) => {
      asked.push(`git ${args.join(' ')}`);
      return overrides.git?.(args) ?? ok('');
    },
    exists: async () => false,
    remove: async () => undefined,
    folder: async (path) => {
      await mkdir(path, { recursive: true });
      return ok(undefined);
    },
    lock: (_path, work) => work(),
  };
  const slots: Slots = {
    create: async (runId, _repository, at) => {
      const path = join(root, 'copies', runId);
      await mkdir(join(path, '.git', 'edgar-home'), { recursive: true });
      asked.push(`create ${at ?? ''}`);
      return ok({ runId, path });
    },
    check: async (runId) => ok({ runId, path: slot.path }),
    remove: async () => {
      asked.push('remove');
      await overrides.remove?.();
    },
    fetchMirror: async () => ok(''),
  };
  const context: ChecksContext = {
    sessionRoot: '/srv/sessions',
    searchPath: '/usr/bin:/bin',
    registryProxyUrl: 'http://127.0.0.1:7002',
    effects: {
      write: (_path, written) => {
        text = written;
        return ok(undefined);
      },
      run: async (argv) => {
        asked.push(`run ${argv.join(' ')}`);
        return 0;
      },
      capture: async (argv) => {
        asked.push(`unit ${argv.join(' ')}`);
        const output = /EDGAR_OUTPUT="([^"]+)"/.exec(text)?.[1] ?? '';
        return { code: (await overrides.unit?.(output, argv)) ?? 0, output: 'the end' };
      },
    },
    secrets: [],
    facts: async () => overrides.facts ?? host,
    checkout: {
      slots,
      git,
      repositoryOf: async () =>
        ok({
          repository: { name: 'octo/web', url: 'https://github.com/octo/web.git' },
          project: 'web',
        }),
      runsRoot: join(root, 'runs'),
      prepare: async (path) => {
        asked.push('prepare');
        const ready = (await overrides.prepare?.(path)) ?? true;
        return ready
          ? ok(undefined)
          : err(
              problem(errors, 'error_setup_failed', { step: 'native', code: '2', output: 'none' }),
            );
      },
    },
    logger: {
      log: (level, message) => {
        asked.push(`${level}: ${message}`);
      },
    },
  };
  return {
    asked,
    open: (busy = 1) =>
      sandboxOf(context, { busy, close: 1 })(slot, ['web/page.html', 'gone.png'], signal),
  };
}

/**
 * Keeps the words of what was asked, so a test reads the order of things.
 * @param asked What was asked.
 * @returns The first words.
 */
function words(asked: readonly string[]): readonly string[] {
  return asked.map((line) =>
    line.startsWith('git ')
      ? `git ${['add', 'diff', 'apply'].find((word) => line.includes(` ${word} `)) ?? ''}`
      : (line.split(' ')[0] ?? ''),
  );
}

describe('the sandbox port', () => {
  test('runs a program on a copy of the base with the whole change, with no network, and gives back the files it left', async () => {
    const { asked, open } = worldWith({
      unit: async (output) => {
        await writeFile(join(output, 'home.png'), 'picture');
        return 0;
      },
    });
    await using sandbox = open();
    const answer = await sandbox.run(program, signal);
    expect(answer).toMatchObject({ ok: true, value: { exitCode: 0, timedOut: false, output: '' } });
    expect(
      answer.ok
        ? answer.value.files.map((file) => [file.name, Buffer.from(file.contents).toString()])
        : [],
    ).toEqual([['home.png', 'picture']]);
    expect(words(asked)).toEqual(['create', 'git add', 'git diff', 'git apply', 'prepare', 'unit']);
    const unit = asked.at(-1) ?? '';
    const argv = unit.split(' ');
    const main = argv.find((part) => part.endsWith('/look.mjs')) ?? '';
    expect(unit).toContain(' 120 --no-network -- node ');
    expect(unit.endsWith('/look.mjs --port 4000')).toBe(true);
    expect(await readFile(main, 'utf8')).toBe('export {};\n');
    expect(await readFile(main.replace('look.mjs', 'pages.json'), 'utf8')).toBe('[]\n');
  });

  test('copies the change through git, binary and by its own paths, and never through text', async () => {
    const { asked, open } = worldWith();
    await using sandbox = open();
    await sandbox.run(program, signal);
    const diff = asked.find((line) => line.includes(' diff ')) ?? '';
    for (const option of [
      '--literal-pathspecs',
      '--binary',
      '--full-index',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      `-C ${slot.path} `,
    ])
      expect(diff).toContain(option);
    expect(diff.endsWith(` ${base} -- web/page.html gone.png`)).toBe(true);
    const patch = /--output=(\S+)/.exec(diff)?.[1] ?? '';
    const apply = asked.find((line) => line.includes(' apply ')) ?? '';
    expect(apply).toContain('--allow-empty');
    expect(patch !== '' && apply.endsWith(patch)).toBe(true);
    expect(patch.startsWith(join(root, 'copies'))).toBe(true);
  });

  test('keeps one copy of each kind for every program, leaves the base untouched, and removes both at the end', async () => {
    const { asked, open } = worldWith();
    {
      await using sandbox = open();
      await sandbox.run({ ...program, copy: 'base', network: 'registries' }, signal);
      await sandbox.run({ ...program, copy: 'base' }, signal);
      await sandbox.run(program, signal);
      await sandbox.run(program, signal);
      expect(
        asked.filter((line) => line.startsWith('unit ') && !line.includes('--no-network')),
      ).toHaveLength(1);
    }
    expect(words(asked)).toEqual([
      'create',
      'prepare',
      'unit',
      'unit',
      'create',
      'git add',
      'git diff',
      'git apply',
      'prepare',
      'unit',
      'unit',
      'remove',
      'remove',
    ]);
  });

  test('programs on the same copy take turns, and each gets an output folder of its own', async () => {
    let running = 0;
    let most = 0;
    const outputs = new Set<string>();
    const { open } = worldWith({
      unit: async (output) => {
        running += 1;
        most = Math.max(most, running);
        outputs.add(output);
        await Bun.sleep(5);
        running -= 1;
        return 0;
      },
    });
    await using sandbox = open();
    await Promise.all([sandbox.run(program, signal), sandbox.run(program, signal)]);
    expect([most, outputs.size]).toEqual([1, 2]);
  });

  test('a failed program answers its exit code, the end of its output and the files it left', async () => {
    const { open } = worldWith({
      unit: async (output) => {
        await writeFile(join(output, 'log.txt'), 'why');
        return 3;
      },
    });
    await using sandbox = open();
    expect(await sandbox.run(program, signal)).toMatchObject({
      ok: true,
      value: { exitCode: 3, output: 'the end', files: [{ name: 'log.txt' }] },
    });
  });

  test.each([
    ['a link', (output: string) => symlink('/etc/hosts', join(output, 'hosts.png'))],
    ['a folder', (output: string) => mkdir(join(output, 'pages'))],
    ['a hidden file', (output: string) => writeFile(join(output, '.env'), 'x')],
    [
      'a file over 5 MiB',
      (output: string) => writeFile(join(output, 'big.png'), Buffer.alloc(5 * 1024 * 1024 + 1)),
    ],
    [
      'more than 60 files',
      async (output: string) => {
        for (let index = 0; index < 61; index += 1)
          await writeFile(join(output, `${index}.png`), '');
      },
    ],
    [
      'more than 64 MiB together',
      async (output: string) => {
        for (let index = 0; index < 13; index += 1)
          await writeFile(join(output, `${index}.png`), Buffer.alloc(5 * 1024 * 1024));
      },
    ],
    [
      'an output folder swapped for a link',
      async (output: string) => {
        await rm(output, { recursive: true });
        await mkdir(`${output}-real`);
        await symlink(`${output}-real`, output);
      },
    ],
    ['no output folder', (output: string) => rm(output, { recursive: true })],
  ])('refuses the whole answer of a program that leaves %s', async (_what, leave) => {
    const { open } = worldWith({
      unit: async (output) => {
        await leave(output);
        return 0;
      },
    });
    await using sandbox = open();
    expect(await sandbox.run(program, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_sandbox_output_refused', provider: 'sandbox', operation: 'run' },
    });
  });

  test('a busy pool is waited for once, then said', async () => {
    const busy = worldWith({ unit: async () => 75 });
    await using sandbox = busy.open();
    expect(await sandbox.run(program, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_check_busy' },
    });
    expect(busy.asked.filter((line) => line.startsWith('unit '))).toHaveLength(2);
    const codes = [75, 0];
    const free = worldWith({ unit: async () => codes.shift() ?? 1 });
    await using second = free.open();
    expect(await second.run(program, signal)).toMatchObject({ ok: true, value: { exitCode: 0 } });
  });

  test('a launcher that refuses, or a host that cannot take the network away, is said and never weakened', async () => {
    const refused = worldWith({ unit: async () => 64 });
    await using sandbox = refused.open();
    expect(await sandbox.run(program, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_check_refused' },
    });
    expect(refused.asked.filter((line) => line.startsWith('unit '))).toHaveLength(1);
    const old = worldWith({ facts: { ...host, systemd: 237 } });
    await using second = old.open();
    expect(await second.run(program, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_sandbox_unenforceable' },
    });
  });

  test('a stopped program answers with the files it left so far', async () => {
    const controller = new AbortController();
    const { asked, open } = worldWith({
      unit: async (output) => {
        await writeFile(join(output, 'first.png'), 'one');
        controller.abort();
        return new Promise<number>(() => undefined);
      },
    });
    await using sandbox = open();
    expect(await sandbox.run(program, controller.signal)).toMatchObject({
      ok: true,
      value: { exitCode: null, timedOut: true, files: [{ name: 'first.png' }] },
    });
    expect(asked.some((line) => line.startsWith('run ') && line.includes(' stop '))).toBe(true);
  });

  test('a copy whose setup did not finish runs nothing, is set up once, and is still removed', async () => {
    const { asked, open } = worldWith({ prepare: async () => false });
    {
      await using sandbox = open();
      for (const turn of [1, 2])
        expect([turn, await sandbox.run(program, signal)]).toMatchObject([
          turn,
          { ok: false, error: { code: 'error_sandbox_setup_failed' } },
        ]);
    }
    expect(words(asked)).toEqual([
      'create',
      'git add',
      'git diff',
      'git apply',
      'prepare',
      'remove',
    ]);
  });

  test('a copy the change cannot be put into is removed at once', async () => {
    const { asked, open } = worldWith({
      git: (args) =>
        args.includes('apply')
          ? {
              ok: false,
              error: {
                code: 'error_git_failed',
                kind: 'unavailable',
                message: 'no',
                fix: 'none',
              },
            }
          : ok(''),
    });
    await using sandbox = open();
    expect(await sandbox.run(program, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_git_failed' },
    });
    expect(words(asked)).toEqual(['create', 'git add', 'git diff', 'git apply', 'remove']);
  });

  test('a program outside the contract makes no copy', async () => {
    const { asked, open } = worldWith();
    await using sandbox = open();
    const wrong: readonly SandboxProgram[] = [
      { ...program, main: 'other.mjs' },
      { ...program, main: '../look.mjs', files: [{ name: '../look.mjs', contents: '' }] },
      { ...program, timeoutSeconds: 3601 },
      { ...program, interpreter: [] },
      { ...program, arguments: ['a\0b'] },
    ];
    for (const one of wrong)
      expect(await sandbox.run(one, signal)).toMatchObject({
        ok: false,
        error: { code: 'error_sandbox_program_invalid' },
      });
    expect(asked).toEqual([]);
  });

  test('a closed sandbox runs nothing more', async () => {
    const { asked, open } = worldWith();
    const sandbox = open();
    await sandbox[Symbol.asyncDispose]();
    expect(await sandbox.run(program, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_sandbox_closed' },
    });
    expect(asked).toEqual([]);
  });

  test('a program asked for once its time is over makes no copy', async () => {
    const { asked, open } = worldWith();
    await using sandbox = open();
    expect(await sandbox.run(program, AbortSignal.abort())).toMatchObject({
      ok: false,
      error: { code: 'error_sandbox_closed' },
    });
    expect(asked).toEqual([]);
  });

  test('a program stopped while it waits for a free agent user is not tried again', async () => {
    const controller = new AbortController();
    const { asked, open } = worldWith({
      unit: async () => {
        setTimeout(() => {
          controller.abort();
        }, 0);
        return 75;
      },
    });
    await using sandbox = open(50);
    expect(await sandbox.run(program, controller.signal)).toMatchObject({
      ok: false,
      error: { code: 'error_check_busy' },
    });
    expect(asked.filter((line) => line.startsWith('unit '))).toHaveLength(1);
  });

  test('a copy that cannot be removed is said in the log and fails nothing', async () => {
    const { asked, open } = worldWith({ remove: () => Promise.reject(new Error('stuck')) });
    const sandbox = open();
    await sandbox.run({ ...program, copy: 'base' }, signal);
    await sandbox.run(program, signal);
    await sandbox[Symbol.asyncDispose]();
    expect(asked.filter((line) => line === 'warn: sandbox copy kept')).toHaveLength(2);
  });

  test('closing stops a program left running before it removes the copy', async () => {
    const started = Promise.withResolvers<undefined>();
    const { asked, open } = worldWith({
      unit: () => {
        started.resolve(undefined);
        return new Promise<number>(() => undefined);
      },
    });
    const sandbox = open();
    const left = sandbox.run(program, signal);
    await started.promise;
    await sandbox[Symbol.asyncDispose]();
    expect(words(asked).slice(-2)).toEqual(['run', 'remove']);
    expect(await left).toMatchObject({ ok: true, value: { timedOut: true } });
  });

  test('closing does not wait for a setup that ignores its signal, and that copy is removed when it ends', async () => {
    const gate = Promise.withResolvers<boolean>();
    const { asked, open } = worldWith({ prepare: () => gate.promise });
    const sandbox = open();
    const answer = sandbox.run(program, signal);
    await Bun.sleep(5);
    await sandbox[Symbol.asyncDispose]();
    expect(words(asked)).not.toContain('remove');
    gate.resolve(true);
    expect(await answer).toMatchObject({ ok: false, error: { code: 'error_sandbox_closed' } });
    expect(words(asked).slice(-2)).toEqual(['prepare', 'remove']);
  });
});
