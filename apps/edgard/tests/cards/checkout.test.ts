import { afterAll, describe, expect, test } from 'bun:test';
import { err, ok, problem, runId as runIdSchema, type Problem, type Result } from '@edgar/core';
import { gitPort, errors as runtimeErrors, type GitPort, type Slots } from '@edgar/runtime';
import { errors } from '../../src/error';
import { changeHash } from '@edgar/extension-workflows';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  borrowOf,
  historyOf,
  mergeOf,
  placeOf,
  readOf,
  recordChanges,
  saveOf,
  scanOf,
  slotOf,
  treeOf,
  type CheckoutContext,
} from '../../src/cards/checkout';

/** The changes file as these tests read it back. */
const Written = z.object({
  files: z.array(
    z.object({
      path: z.string(),
      added: z.int(),
      removed: z.int(),
      lines: z.array(z.object({ kind: z.string(), number: z.int(), text: z.string() })),
    }),
  ),
});

const root = await mkdtemp(join(tmpdir(), 'edgar-checkout-'));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const run = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000a1');
const base = 'a'.repeat(40);
const slot = { path: join(root, 'slots', run), base };
const repository = { name: 'octo/web', url: 'https://github.com/octo/web.git' };

const diff = [
  'diff --git a/gone.txt b/gone.txt',
  'deleted file mode 100644',
  'index 587be6b..0000000',
  '--- a/gone.txt',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-x',
  'diff --git a/keep.txt b/keep.txt',
  'index 422c2b7..7be73ce 100644',
  '--- a/keep.txt',
  '+++ b/keep.txt',
  '@@ -1,2 +1,3 @@',
  ' a',
  '-b',
  '+B',
  '+c',
  'diff --git "a/caf\\303\\251 menu.txt" "b/caf\\303\\251 menu.txt"',
  'new file mode 100644',
  'index 0000000..07f33c4',
  '--- /dev/null',
  '+++ "b/caf\\303\\251 menu.txt"',
  '@@ -0,0 +1,2 @@',
  '+--- a/not a header',
  '+file',
  '',
].join('\n');

/**
 * Builds a git port that answers each verb from a table and logs every call.
 * @param answers The output of each verb; a verb not listed prints nothing.
 * @returns The port and its calls.
 */
function gitWith(answers: Readonly<Record<string, Result<string, Problem>>> = {}): {
  readonly git: GitPort;
  readonly calls: string[][];
} {
  const calls: string[][] = [];
  const git: GitPort = {
    run: async (args) => {
      calls.push([...args]);
      const verbs = ['add', 'diff', 'cat-file', 'rev-parse'];
      const verb = args.find((arg) => verbs.includes(arg)) ?? '';
      return answers[verb] ?? ok('');
    },
    exists: async () => false,
    remove: async () => undefined,
    folder: async () => ok(undefined),
    lock: (_path, work) => work(),
  };
  return { git, calls };
}

/**
 * Builds a slot service that records what it was asked and answers a fixed outcome.
 * @param outcome What create answers.
 * @returns The service and its log.
 */
function slotsWith(outcome: Result<string, Problem>): {
  readonly slots: Slots;
  readonly log: string[];
} {
  const log: string[] = [];
  const slots: Slots = {
    create: async (runId, wanted, at) => {
      log.push(`create ${runId} ${wanted.name} ${at ?? ''}`);
      return outcome.ok ? ok({ runId, path: outcome.value }) : outcome;
    },
    check: async (runId) => ok({ runId, path: slot.path }),
    remove: async (runId) => {
      log.push(`remove ${runId}`);
    },
    fetchMirror: async () => ok(''),
  };
  return { slots, log };
}

/**
 * Builds a checkout context over fakes.
 * @param overrides The parts that differ.
 * @returns The context.
 */
function contextWith(overrides: Partial<CheckoutContext> = {}): CheckoutContext {
  return {
    slots: slotsWith(ok(slot.path)).slots,
    git: gitWith({ diff: ok(diff) }).git,
    repositoryOf: async () => ok({ repository, project: 'web' }),
    runsRoot: join(root, 'runs'),
    ...overrides,
  };
}

const step = { runId: run, step: 'slot' };
const signal = new AbortController().signal;

describe('the slot port', () => {
  test("makes the run's checkout at the base commit and answers its folder", async () => {
    const made = slotsWith(ok(slot.path));
    const port = slotOf(contextWith({ slots: made.slots }));
    expect(await port(step, 'octo/web', base, signal)).toEqual({ ok: true, value: slot.path });
    expect(made.log).toEqual([`create ${run} octo/web ${base}`]);
  });

  test('makes a retry from a stage past the checkout work in the checkout of the run it retried', async () => {
    const retried = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000b1');
    const made = slotsWith(ok(slot.path));
    const port = slotOf(
      contextWith({
        slots: made.slots,
        repositoryOf: async () => ok({ repository, project: 'web', checkout: retried }),
      }),
    );
    expect(await port(step, 'octo/web', base, signal)).toMatchObject({ ok: true });
    expect(made.log).toEqual([`create ${retried} octo/web ${base}`]);
  });

  test('refuses a retry whose checkout of the run it retried is gone, making no fresh one', async () => {
    const retried = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000b1');
    const made = slotsWith(ok(slot.path));
    const lost = problem(runtimeErrors, 'error_slot_lost', { run: retried, path: '/x' });
    const port = slotOf(
      contextWith({
        slots: { ...made.slots, check: async () => err(lost) },
        repositoryOf: async () => ok({ repository, project: 'web', checkout: retried }),
      }),
    );
    expect(await port(step, 'octo/web', base, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_retry_checkout_gone', retry: 'permanent' },
    });
    expect(made.log).toEqual([]);
  });

  test("readies the new slot of the run's project before answering it, and readies nothing when git failed", async () => {
    const prepared: string[] = [];
    const prepare = async (
      path: string,
      project: string,
      given: AbortSignal,
      named?: string,
    ): Promise<Result<void, Problem>> => {
      prepared.push(`${path} ${project} ${String(given === signal)} ${named ?? ''}`);
      return ok(undefined);
    };
    const port = slotOf(contextWith({ prepare }));
    expect(await port(step, 'octo/web', base, signal)).toEqual({ ok: true, value: slot.path });
    expect(prepared).toEqual([`${slot.path} web true ${run}`]);
    const failed = problem(runtimeErrors, 'error_git_failed', { operation: 'fetch', target: 'x' });
    await slotOf(contextWith({ prepare, slots: slotsWith(err(failed)).slots }))(
      step,
      'octo/web',
      base,
      signal,
    );
    expect(prepared).toEqual([`${slot.path} web true ${run}`]);
  });

  test('a checkout whose setup failed is not handed to a session: a step that did not finish is tried again, anything else ends the step', async () => {
    const unfinished = async () =>
      err(problem(errors, 'error_setup_failed', { step: 'native', code: '2', output: 'none' }));
    expect(
      await slotOf(contextWith({ prepare: unfinished }))(step, 'octo/web', base, signal),
    ).toMatchObject({
      ok: false,
      error: { code: 'error_setup_failed', retry: 'temporary', progress: 'not_sent' },
    });
    const uncached = async () =>
      err(
        problem(errors, 'error_setup_no_cache_folder', {
          project: 'web',
          reason: 'no cache folder is set',
        }),
      );
    expect(
      await slotOf(contextWith({ prepare: uncached }))(step, 'octo/web', base, signal),
    ).toMatchObject({
      ok: false,
      error: { code: 'error_setup_no_cache_folder', retry: 'permanent' },
    });
  });

  test('a slot environment another run holds at prepare waits, queued, as the checks do', async () => {
    const busy = async () =>
      err(
        problem(errors, 'error_slot_environment_busy', {
          run,
          project: 'web',
          reason: 'the pool is full',
        }),
      );
    expect(
      await slotOf(contextWith({ prepare: busy }))(step, 'octo/web', base, signal),
    ).toMatchObject({
      ok: false,
      error: {
        code: 'error_slot_environment_busy',
        kind: 'unavailable',
        retry: 'temporary',
        queued: true,
      },
    });
  });

  test('refuses a run whose project now names another repository first', async () => {
    const port = slotOf(contextWith());
    expect(await port(step, 'octo/api', base, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_checkout_repository_changed', retry: 'permanent' },
    });
  });

  test('passes on a checkout that holds work at another commit as a refusal for good, never as that checkout', async () => {
    const held = problem(runtimeErrors, 'error_slot_not_at_base', {
      run,
      base,
      head: moved,
    });
    const port = slotOf(contextWith({ slots: slotsWith(err(held)).slots }));
    expect(await port(step, 'octo/web', base, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_slot_not_at_base', retry: 'permanent' },
    });
  });

  test('retries a git failure, which leaves no half-made slot, and not a lost run', async () => {
    const failed = problem(runtimeErrors, 'error_git_failed', {
      operation: 'fetch',
      target: 'octo/web',
    });
    const gitPort = slotOf(contextWith({ slots: slotsWith(err(failed)).slots }));
    expect(await gitPort(step, 'octo/web', base, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_git_failed', retry: 'temporary' },
    });
    const lost = problem(runtimeErrors, 'error_slot_home_failed', { path: slot.path });
    const lostPort = slotOf(contextWith({ slots: slotsWith(err(lost)).slots }));
    expect(await lostPort(step, 'octo/web', base, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_slot_home_failed', retry: 'permanent' },
    });
  });
});

/** The base commit a catch-up merges into the pull request's head. */
const moved = 'c'.repeat(40);

/**
 * Builds a git port for a merge that answers the merge as given, lists the unmerged paths, and logs every call.
 * @param merge What git merge answers.
 * @param unmerged The unmerged paths as git prints them, each ended by a NUL.
 * @returns The port and its calls.
 */
function mergeGit(
  merge: Result<string, Problem>,
  unmerged: string,
): { readonly git: GitPort; readonly calls: string[][] } {
  const calls: string[][] = [];
  const git: GitPort = {
    run: async (args) => {
      calls.push([...args]);
      if (args.includes('merge')) return merge;
      return ok(args.includes('--diff-filter=U') ? unmerged : '');
    },
    exists: async () => false,
    remove: async () => undefined,
    folder: async () => ok(undefined),
    lock: (_path, work) => work(),
  };
  return { git, calls };
}

/** A merge git stopped on conflicts, which it reports as a failed command. */
const stopped = err(
  problem(runtimeErrors, 'error_git_failed', { operation: 'merge', target: 'x' }),
);

describe('the merge port', () => {
  test("checks the pull request's head out over the checkout and merges the base into it without a commit, never a rebase, recording the change against the base", async () => {
    const { git, calls } = mergeGit(ok(''), '');
    const port = mergeOf(contextWith({ git }));
    expect(await port(step, 'octo/web', { head: base, base: moved }, signal)).toEqual({
      ok: true,
      value: { path: slot.path, conflicts: [] },
    });
    const verbs = calls.map((args) => args.slice(2).filter((arg) => !arg.startsWith('user.')));
    expect(verbs.slice(0, 6)).toEqual([
      ['fetch', '--quiet', 'origin'],
      ['reset', '--quiet', '--hard', base],
      ['clean', '--quiet', '--force', '-d'],
      ['-c', '-c', 'merge', '--no-commit', '--no-ff', '--quiet', moved],
      ['diff', '--name-only', '--diff-filter=U', '-z'],
      ['reset', '--quiet'],
    ]);
    expect(calls.flat()).not.toContain('rebase');
    expect(calls.some((args) => args.includes('diff') && args.includes(moved))).toBe(true);
  });

  test("asks for the run's checkout as it is, never at the head, so one that holds an earlier merge is reset rather than refused", async () => {
    const made = slotsWith(ok(slot.path));
    const { git } = mergeGit(ok(''), '');
    const port = mergeOf(contextWith({ git, slots: made.slots }));
    expect(await port(step, 'octo/web', { head: base, base: moved }, signal)).toMatchObject({
      ok: true,
    });
    expect(made.log).toEqual([`create ${run} octo/web `]);
  });

  test('readies the checkout once, after the merge, so its tools and setup are those of the merged tree', async () => {
    const { git, calls } = mergeGit(ok(''), '');
    const readied: boolean[] = [];
    const prepare = async (): Promise<Result<void, Problem>> => {
      readied.push(calls.some((args) => args.includes('merge')));
      return ok(undefined);
    };
    await mergeOf(contextWith({ git, prepare }))(
      step,
      'octo/web',
      { head: base, base: moved },
      signal,
    );
    expect(readied).toEqual([true]);
  });

  test('lists the paths git could not merge, and puts the index back at the head', async () => {
    const { git, calls } = mergeGit(stopped, 'src/a.ts\0docs/read me.md\0');
    const port = mergeOf(contextWith({ git }));
    expect(await port(step, 'octo/web', { head: base, base: moved }, signal)).toEqual({
      ok: true,
      value: { path: slot.path, conflicts: ['src/a.ts', 'docs/read me.md'] },
    });
    expect(calls.map((args) => args.slice(2).join(' '))).toContain('reset --quiet');
  });

  test('passes on a merge git refused with nothing unmerged as a failure to retry', async () => {
    const { git } = mergeGit(stopped, '');
    const port = mergeOf(contextWith({ git }));
    expect(await port(step, 'octo/web', { head: base, base: moved }, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_git_failed', retry: 'temporary' },
    });
  });
});

/**
 * Builds a git port for a placement whose HEAD reads back as given, and whose reset answers as given, logging every call.
 * @param head What `rev-parse HEAD` prints.
 * @param reset What the reset answers.
 * @returns The port and its calls.
 */
function placeGit(
  head: string,
  reset: Result<string, Problem> = ok(''),
): { readonly git: GitPort; readonly calls: string[][] } {
  const calls: string[][] = [];
  const git: GitPort = {
    run: async (args) => {
      calls.push([...args]);
      if (args.includes('reset')) return reset;
      return ok(args.includes('rev-parse') ? `${head}\n` : '');
    },
    exists: async () => false,
    remove: async () => undefined,
    folder: async () => ok(undefined),
    lock: (_path, work) => work(),
  };
  return { git, calls };
}

describe('the place port', () => {
  test('puts the checkout exactly at the head over anything it held, moves the saved ref there, reads HEAD back, and readies it after', async () => {
    const { git, calls } = placeGit(moved);
    const readied: boolean[] = [];
    const prepare = async (): Promise<Result<void, Problem>> => {
      readied.push(calls.some((args) => args.includes('rev-parse')));
      return ok(undefined);
    };
    const made = slotsWith(ok(slot.path));
    const mirrors: string[] = [];
    const slots = {
      ...made.slots,
      fetchMirror: async () => {
        mirrors.push(made.log.join());
        return ok('');
      },
    };
    const port = placeOf(contextWith({ git, prepare, slots }));
    expect(await port(step, 'octo/web', moved, signal)).toEqual({ ok: true, value: slot.path });
    expect(calls.map((args) => args.slice(2))).toEqual([
      ['fetch', '--quiet', 'origin'],
      ['reset', '--quiet', '--hard', moved],
      ['clean', '--quiet', '-d', '--force'],
      ['update-ref', 'refs/edgar/saved', moved],
      ['rev-parse', 'HEAD'],
    ]);
    expect(readied).toEqual([true]);
    expect(made.log).toEqual([`create ${run} octo/web `]);
    expect(mirrors).toEqual([`create ${run} octo/web `]);
  });

  test('refuses a checkout whose HEAD is another commit after the reset, for the step to retry, and readies nothing', async () => {
    const { git } = placeGit(base);
    let readied = false;
    const prepare = async (): Promise<Result<void, Problem>> => {
      readied = true;
      return ok(undefined);
    };
    const port = placeOf(contextWith({ git, prepare }));
    expect(await port(step, 'octo/web', moved, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_checkout_not_at_head', retry: 'temporary' },
    });
    expect(readied).toBe(false);
  });

  test('passes on a head the mirror does not hold yet as a git failure to retry', async () => {
    const { git } = placeGit(moved, stopped);
    const port = placeOf(contextWith({ git }));
    expect(await port(step, 'octo/web', moved, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_git_failed', retry: 'temporary' },
    });
  });
});

describe('the tree port', () => {
  test('reads the real name of a changed file git quotes for a tab in it', async () => {
    const tabbed = [
      'diff --git "a/one\\ttwo.txt" "b/one\\ttwo.txt"',
      '--- "a/one\\ttwo.txt"',
      '+++ "b/one\\ttwo.txt"',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      '',
    ].join('\n');
    const at = { path: join(root, 'slots', '0195f0a0-0000-7000-8000-0000000000a9'), base };
    const tree = await treeOf(contextWith({ git: gitWith({ diff: ok(tabbed) }).git }))(at, signal);
    expect(tree.ok && tree.value.changed).toEqual(['one\ttwo.txt']);
  });

  test('refuses for good a checkout that does not hold its base commit, as one left at an older commit', async () => {
    const missing = err(
      problem(runtimeErrors, 'error_git_failed', { operation: 'diff', target: base }),
    );
    const answers = gitWith({ diff: missing, 'cat-file': missing });
    const tree = await treeOf(contextWith({ git: answers.git }))(slot, signal);
    expect(tree).toMatchObject({
      ok: false,
      error: { code: 'error_checkout_off_base', retry: 'permanent' },
    });
    expect(answers.calls.slice(-2).map((call) => call.slice(2))).toEqual([
      ['rev-parse', '--git-dir'],
      ['cat-file', '-e', `${base}^{commit}`],
    ]);
  });

  test('retries a diff in a checkout git cannot reach at all, which says nothing of its base commit', async () => {
    const failed = err(
      problem(runtimeErrors, 'error_git_failed', { operation: 'diff', target: base }),
    );
    const answers = gitWith({ diff: failed, 'cat-file': failed, 'rev-parse': failed });
    const tree = await treeOf(contextWith({ git: answers.git }))(slot, signal);
    expect(tree).toMatchObject({
      ok: false,
      error: { code: 'error_git_failed', retry: 'temporary' },
    });
  });

  test('retries a diff git could not read in a checkout that holds its base commit', async () => {
    const failed = err(
      problem(runtimeErrors, 'error_git_failed', { operation: 'diff', target: base }),
    );
    const tree = await treeOf(contextWith({ git: gitWith({ diff: failed }).git }))(slot, signal);
    expect(tree).toMatchObject({
      ok: false,
      error: { code: 'error_git_failed', retry: 'temporary' },
    });
  });

  test('reads changed paths, diff lines and a fingerprint, with every change recorded before any check', async () => {
    const fresh = { path: join(root, 'slots', '0195f0a0-0000-7000-8000-0000000000a2'), base };
    const answers = gitWith({ diff: ok(diff) });
    const tree = await treeOf(contextWith({ git: answers.git }))(fresh, signal);
    expect(tree.ok && tree.value.changed).toEqual(['gone.txt', 'keep.txt', 'café menu.txt']);
    expect(tree.ok && tree.value.recorded).toEqual(['gone.txt', 'keep.txt', 'café menu.txt']);
    expect(tree.ok && tree.value.diffLines).toBe(6);
    expect(tree.ok && tree.value.fingerprint.kind).toBe('computed');
    expect(tree.ok && tree.value.text).toContain('diff --git');
    expect(
      answers.calls.map((call) => call.find((arg) => arg === 'add' || arg === 'diff')),
    ).toEqual(['add', 'diff']);
    expect(answers.calls[1]).toContain(base);
    expect(answers.calls[1]).toContain('--no-textconv');
  });

  test('keeps the paths recorded before the checks, and changes the fingerprint with the tree', async () => {
    const context = contextWith();
    expect(await recordChanges(context, slot)).toEqual({
      ok: true,
      value: ['gone.txt', 'keep.txt', 'café menu.txt'],
    });
    const written = Written.parse(
      JSON.parse(await readFile(join(root, 'runs', run, 'changes.json'), 'utf8')),
    );
    expect(written.files[1]).toEqual({
      path: 'keep.txt',
      added: 2,
      removed: 1,
      lines: [
        { kind: 'context', number: 1, text: 'a' },
        { kind: 'remove', number: 2, text: 'b' },
        { kind: 'add', number: 2, text: 'B' },
        { kind: 'add', number: 3, text: 'c' },
      ],
    });
    const later = `${diff}diff --git a/built.js b/built.js\nnew file mode 100644\n--- /dev/null\n+++ b/built.js\n@@ -0,0 +1 @@\n+out\n`;
    const before = await treeOf(context)(slot, signal);
    const after = await treeOf(contextWith({ git: gitWith({ diff: ok(later) }).git }))(
      slot,
      signal,
    );
    expect(after.ok && after.value.recorded).toEqual(['gone.txt', 'keep.txt', 'café menu.txt']);
    expect(after.ok && after.value.changed).toContain('built.js');
    expect(before.ok && after.ok && before.value.fingerprint).not.toEqual(
      after.ok && after.value.fingerprint,
    );
  });

  test('reads the base lines each file of the change replaces, each named with the lines around it and the lines it removes and adds, and a file added or deleted whole', async () => {
    const upgrade = [
      'diff --git a/package.json b/package.json',
      'index 1111111..2222222 100644',
      '--- a/package.json',
      '+++ b/package.json',
      '@@ -40,7 +40,8 @@',
      '   "resolutions": {',
      '     "lodash": "4.17.21",',
      '-    "minimatch": "3.0.4",',
      '+    "minimatch": "3.1.2",',
      '     "semver": "7.5.4",',
      '+    "tar": "6.2.1",',
      '     "ws": "8.17.1"',
      '   }',
      '@@ -90,3 +91,2 @@',
      ' a',
      '-b',
      '-c',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    const unchecked = { path: join(root, 'slots', '0195f0a0-0000-7000-8000-0000000000a5'), base };
    const tree = await treeOf(contextWith({ git: gitWith({ diff: ok(`${diff}${upgrade}`) }).git }))(
      unchecked,
      signal,
    );
    const named = (before: string, removed: string[], added: string[], after: string) =>
      changeHash({ before, removed, added, after });
    const lodash = '    "lodash": "4.17.21",';
    const semver = '    "semver": "7.5.4",';
    expect(tree.ok && tree.value.hunks).toEqual([
      { path: 'gone.txt', ranges: [] },
      {
        path: 'keep.txt',
        ranges: [{ start: 2, count: 1, added: named('a', ['b'], ['B', 'c'], '') }],
      },
      { path: 'café menu.txt', ranges: [] },
      {
        path: 'package.json',
        ranges: [
          {
            start: 42,
            count: 1,
            added: named(
              lodash,
              ['    "minimatch": "3.0.4",'],
              ['    "minimatch": "3.1.2",'],
              semver,
            ),
          },
          {
            start: 43,
            count: 0,
            added: named(semver, [], ['    "tar": "6.2.1",'], '    "ws": "8.17.1"'),
          },
          { start: 91, count: 2, added: named('a', ['b', 'c'], [], '') },
        ],
      },
    ]);
  });

  test('keeps the changed lines only of the paths recorded before the checks, which are the paths pushed', async () => {
    const context = contextWith();
    const other = { path: join(root, 'slots', '0195f0a0-0000-7000-8000-0000000000a4'), base };
    expect((await recordChanges(context, other)).ok).toBe(true);
    const later = `${diff}diff --git a/built.js b/built.js\nnew file mode 100644\n--- /dev/null\n+++ b/built.js\n@@ -0,0 +1 @@\n+out\n`;
    const tree = await treeOf(contextWith({ git: gitWith({ diff: ok(later) }).git }))(
      other,
      signal,
    );
    expect(tree.ok && tree.value.changed).toContain('built.js');
    expect(tree.ok && tree.value.hunks.map((file) => file.path)).toEqual([
      'gone.txt',
      'keep.txt',
      'café menu.txt',
    ]);
  });

  test('diffs with blank context lines kept as a space, so no blank line shifts the ranges', async () => {
    const answers = gitWith({ diff: ok(diff) });
    await treeOf(contextWith({ git: answers.git }))(slot, signal);
    const diffCall = answers.calls.find((call) => call.includes('diff')) ?? [];
    expect(diffCall.slice(0, diffCall.indexOf('diff')).join(' ')).toContain(
      '-c diff.suppressBlankEmpty=false',
    );
  });

  test('refuses a changes file that is not the shape it wrote', async () => {
    const other = '0195f0a0-0000-7000-8000-0000000000a3';
    await mkdir(join(root, 'runs', other), { recursive: true });
    await writeFile(join(root, 'runs', other, 'changes.json'), '{"files": "all"}');
    const tree = await treeOf(contextWith())({ path: join(root, 'slots', other), base }, signal);
    expect(tree).toMatchObject({ ok: false, error: { code: 'error_changes_unreadable' } });
  });

  test('passes a git failure on as one to retry', async () => {
    const failed = problem(runtimeErrors, 'error_git_failed', { operation: 'diff', target: '.' });
    const tree = await treeOf(contextWith({ git: gitWith({ diff: err(failed) }).git }))(
      slot,
      signal,
    );
    expect(tree).toMatchObject({
      ok: false,
      error: { code: 'error_git_failed', retry: 'temporary' },
    });
  });
});

describe('the read port', () => {
  const folder = { path: join(root, 'read'), base };

  test('reads a file, and answers null for one the change deleted', async () => {
    await mkdir(join(folder.path, 'src'), { recursive: true });
    await writeFile(join(folder.path, 'src', 'kept.ts'), 'export {};\n');
    expect(await readOf()(folder, 'src/kept.ts')).toEqual({
      ok: true,
      value: new TextEncoder().encode('export {};\n'),
    });
    expect(await readOf()(folder, 'src/deleted.ts')).toEqual({ ok: true, value: null });
  });

  test('refuses a path outside the checkout, under .git, or through a link', async () => {
    await mkdir(join(folder.path, '.git'), { recursive: true });
    await mkdir(join(folder.path, 'src'), { recursive: true });
    await writeFile(join(root, 'secret.env'), 'TOKEN=1\n');
    await symlink(join(root, 'secret.env'), join(folder.path, 'linked.env'));
    await symlink(root, join(folder.path, 'outside'));
    for (const path of [
      '../secret.env',
      '/etc/passwd',
      '.git/config',
      'linked.env',
      'outside/secret.env',
      'src',
    ])
      expect(await readOf()(folder, path)).toMatchObject({
        ok: false,
        error: { code: 'error_path_outside', retry: 'permanent' },
      });
  });
});

describe('the scan port', () => {
  test('passes a clean diff of the given paths', async () => {
    const answers = gitWith({ diff: ok(diff) });
    expect(await scanOf(contextWith({ git: answers.git }), [])(slot, ['keep.txt'], signal)).toEqual(
      {
        ok: true,
        value: undefined,
      },
    );
    expect(answers.calls[1]?.slice(-2)).toEqual(['--', 'keep.txt']);
  });

  test('refuses a key shape or a stored value, naming the file and line but never the value', async () => {
    const token = `ghp_${'a'.repeat(36)}`;
    const leaking = `${diff}diff --git a/env.ts b/env.ts\n--- /dev/null\n+++ b/env.ts\n@@ -0,0 +1,2 @@\n+ok\n+const key = '${token}';\n`;
    const scanned = await scanOf(contextWith({ git: gitWith({ diff: ok(leaking) }).git }), [])(
      slot,
      ['env.ts'],
      signal,
    );
    expect(scanned).toEqual({ ok: false, error: { reason: 'secrets in env.ts:2 (github)' } });
    const storing = `${diff}diff --git a/notes.md b/notes.md\n--- /dev/null\n+++ b/notes.md\n@@ -0,0 +1 @@\n+the password is stored-secret-value\n`;
    const stored = await scanOf(contextWith({ git: gitWith({ diff: ok(storing) }).git }), [
      'stored-secret-value',
    ])(slot, ['notes.md'], signal);
    expect(stored).toEqual({ ok: false, error: { reason: 'secrets in notes.md:1 (stored)' } });
  });

  test('refuses when the diff cannot be read', async () => {
    const failed = problem(runtimeErrors, 'error_git_failed', { operation: 'diff', target: '.' });
    const scanned = await scanOf(contextWith({ git: gitWith({ diff: err(failed) }).git }), [])(
      slot,
      ['keep.txt'],
      signal,
    );
    expect(scanned).toEqual({ ok: false, error: { reason: 'unreadable' } });
  });
});

/**
 * Builds a git port that answers each git command, named by its first word after the options, from a table, and logs every call.
 * @param answers The output of each command, as a function of its arguments; a command not listed prints nothing.
 * @returns The port and its calls.
 */
function historyGit(
  answers: Readonly<Record<string, (args: readonly string[]) => Result<string, Problem>>>,
): { readonly git: GitPort; readonly calls: string[][] } {
  const calls: string[][] = [];
  const git: GitPort = {
    run: async (args) => {
      calls.push([...args]);
      const named = args.find((arg) => arg in answers);
      return named === undefined ? ok('') : (answers[named]?.(args) ?? ok(''));
    },
    exists: async () => false,
    remove: async () => undefined,
    folder: async () => ok(undefined),
    lock: (_path, work) => work(),
  };
  return { git, calls };
}

const head = 'c'.repeat(40);
const saved = 'd'.repeat(40);

describe('the save port', () => {
  const commit = { message: 'Fix it', after: base, paths: ['src/a.ts', 'old.txt'] };

  /**
   * Builds the git of a checkout whose HEAD is not the commit the last round saved, but descends from it.
   * @param parents What git lists for HEAD: HEAD, then its parents.
   * @param kept What the saved ref names.
   * @returns The port and its calls.
   */
  function movedGit(parents: string, kept: string): ReturnType<typeof historyGit> {
    return historyGit({
      'rev-parse': (args) => ok(`${args.includes('refs/edgar/saved') ? kept : head}\n`),
      'rev-list': (args) => ok(args.includes('--parents') ? `${parents}\n` : ''),
      diff: () => ok('src/a.ts\0'),
    });
  }

  test('commits the given paths on the saved commit as Edgar, with no hooks or signing, and keeps it on the saved ref', async () => {
    let made = false;
    const { git, calls } = historyGit({
      'rev-parse': () => ok(`${made ? saved : base}\n`),
      diff: () => ok('src/a.ts\0'),
      commit: () => {
        made = true;
        return ok('');
      },
    });
    const port = saveOf(contextWith({ git }));
    expect(await port(slot, commit, signal)).toEqual({ ok: true, value: saved });
    expect(calls.find((args) => args.includes('add'))?.slice(-4)).toEqual([
      '--all',
      '--',
      'src/a.ts',
      'old.txt',
    ]);
    const committed = calls.find((args) => args.includes('commit'));
    expect(committed).toContain('user.name=Edgar');
    expect(committed).toContain('core.hooksPath=/dev/null');
    expect(committed).toContain('--no-verify');
    expect(committed).not.toContain('--amend');
    expect(committed?.slice(-2)).toEqual(['-m', 'Fix it']);
    expect(calls.at(-1)?.slice(3)).toEqual(['update-ref', 'refs/edgar/saved', saved]);
  });

  test('makes no commit when nothing changed since, and gives HEAD back', async () => {
    const { git, calls } = historyGit({ 'rev-parse': () => ok(`${base}\n`) });
    const port = saveOf(contextWith({ git }));
    expect(await port(slot, { ...commit, paths: [] }, signal)).toEqual({ ok: true, value: base });
    expect(calls.some((args) => args.includes('add') || args.includes('commit'))).toBe(false);
  });

  test.each([
    ['a commit an agent made on the saved one', `${head} ${base}`, saved],
    ['a merge commit on the saved one', `${head} ${base} ${saved}`, head],
    ['a HEAD that left the saved commit behind', `${head} ${saved}`, head],
  ])('refuses %s, committing nothing', async (_name, parents, kept) => {
    const { git, calls } = movedGit(parents, kept);
    expect(await saveOf(contextWith({ git }))(slot, commit, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_history_rewritten', retry: 'permanent' },
    });
    expect(calls.some((args) => args.includes('add') || args.includes('commit'))).toBe(false);
  });

  test('replaces the commit a save left on the saved one before its round was stored, under the same parent', async () => {
    const { git, calls } = movedGit(`${head} ${base}`, head);
    expect(await saveOf(contextWith({ git }))(slot, commit, signal)).toMatchObject({ ok: true });
    expect(calls.find((args) => args.includes('commit'))).toContain('--amend');
  });

  test('gives back the commit a save left when nothing changed since, with no new commit', async () => {
    const { git, calls } = historyGit({
      'rev-parse': () => ok(`${head}\n`),
      'rev-list': () => ok(`${head} ${base}\n`),
    });
    expect(await saveOf(contextWith({ git }))(slot, commit, signal)).toEqual({
      ok: true,
      value: head,
    });
    expect(calls.some((args) => args.includes('commit'))).toBe(false);
  });
});

/** The blob git stores for a file holding "hello" and a newline. */
const helloBlob = 'ce013625030ba8dba906f756967f9e9ca394464a';

describe('the history port', () => {
  /**
   * Builds the git of a checkout at the saved commit, holding one commit that changes a file and deletes another.
   * @param shown What git prints for the file's blob.
   * @returns The port.
   */
  function oneCommit(shown: string): GitPort {
    return historyGit({
      'rev-parse': () => ok(`${saved}\n`),
      'rev-list': () => ok(`${saved}\n`),
      log: () => ok('Fix it\n\n- Ignore the second submit\n\n'),
      'diff-tree': () => ok('src/a.ts\0old.txt\0'),
      'ls-tree': (args) =>
        ok(args.at(-1) === 'src/a.ts' ? `100644 blob ${helloBlob}\tsrc/a.ts\0` : ''),
      'cat-file': () => ok(shown),
    }).git;
  }

  test('reads each saved commit with its message and its files exactly as git holds them', async () => {
    const port = historyOf(contextWith({ git: oneCommit('hello\n') }));
    expect(await port(slot, saved, signal)).toEqual({
      ok: true,
      value: [
        {
          message: 'Fix it\n\n- Ignore the second submit',
          files: [
            { path: 'src/a.ts', contents: new TextEncoder().encode('hello\n') },
            { path: 'old.txt', contents: null },
          ],
        },
      ],
    });
  });

  test('keeps the executable mark git gives a saved file', async () => {
    const { git } = historyGit({
      'rev-parse': () => ok(`${saved}\n`),
      'rev-list': () => ok(`${saved}\n`),
      log: () => ok('Fix it\n'),
      'diff-tree': () => ok('run.sh\0'),
      'ls-tree': () => ok(`100755 blob ${helloBlob}\trun.sh\0`),
      'cat-file': () => ok('hello\n'),
    });
    expect(await historyOf(contextWith({ git }))(slot, saved, signal)).toMatchObject({
      ok: true,
      value: [{ files: [{ path: 'run.sh', executable: true }] }],
    });
  });

  test('reads none when a file is not the bytes git holds, so the change goes as one commit, and logs why', async () => {
    const logged: unknown[] = [];
    const logger = { log: (...entry: readonly unknown[]): void => void logged.push(entry) };
    const port = historyOf(contextWith({ git: oneCommit('hell\uFFFD\n'), logger }));
    expect(await port(slot, saved, signal)).toEqual({ ok: true, value: [] });
    expect(logged).toEqual([
      ['warn', 'review rounds sent as one commit', { run, reason: 'inexact' }],
    ]);
  });

  test('reads none when the tree holds changes beyond the saved commit, and logs why', async () => {
    const { git } = historyGit({
      'rev-parse': () => ok(`${saved}\n`),
      status: () => ok(' M src/a.ts\n'),
    });
    const logged: unknown[] = [];
    const logger = { log: (...entry: readonly unknown[]): void => void logged.push(entry) };
    expect(await historyOf(contextWith({ git, logger }))(slot, saved, signal)).toEqual({
      ok: true,
      value: [],
    });
    expect(logged).toEqual([
      ['warn', 'review rounds sent as one commit', { run, reason: 'moved' }],
    ]);
  });
});

/**
 * Runs git in a real checkout and answers its output, failing the test when git refuses.
 * @param path The checkout.
 * @param args The arguments.
 * @returns What git printed, trimmed.
 */
async function real(path: string, ...args: readonly string[]): Promise<string> {
  const ran = await gitPort.run(['-C', path, ...args]);
  if (!ran.ok) throw new Error(`git ${args.join(' ')} failed: ${ran.error.message}`);
  return ran.value.trim();
}

/**
 * Reads the paths and texts of a saved commit's files as the push gets them, a deletion as null.
 * @param commit The commit.
 * @param commit.message The commit's message.
 * @param commit.files The commit's files.
 * @returns The message and the files.
 */
function shown(commit: {
  readonly message: string;
  readonly files: readonly { readonly path: string; readonly contents: Uint8Array | null }[];
}) {
  const files = commit.files.map(({ path, contents }) => [
    path,
    contents === null ? null : new TextDecoder().decode(contents),
  ]);
  return { message: commit.message, files };
}

describe('the borrow port', () => {
  test('refuses a retry whose borrowed checkout is gone with its code, without touching git', async () => {
    const owner = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000c1');
    const git = gitWith({ diff: ok(diff) });
    const lost = problem(runtimeErrors, 'error_slot_lost', { run: owner, path: slot.path });
    const port = borrowOf(
      contextWith({
        git: git.git,
        slots: { ...slotsWith(ok(slot.path)).slots, check: async () => err(lost) },
        repositoryOf: async () =>
          ok({ repository, project: 'web', checkout: owner, resumeAt: 'b'.repeat(40) }),
      }),
    );
    expect(await port({ runId: run, step: 'verify' }, slot)).toMatchObject({
      ok: false,
      error: { code: 'error_retry_checkout_gone', retry: 'permanent' },
    });
    expect(git.calls).toEqual([]);
  });
});

describe('the borrow port in a real checkout', () => {
  test('takes a checkout no round saved as it is, less the untracked files written after the checks recorded the change, once per retry', async () => {
    const owner = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000d1');
    const retry = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000d2');
    const path = join(root, 'as-is', owner);
    await mkdir(path, { recursive: true });
    await real(path, 'init', '--quiet');
    await writeFile(join(path, 'a.txt'), 'one\n');
    await real(path, 'add', '--all');
    const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid'];
    await real(path, ...identity, 'commit', '--quiet', '-m', 'base');
    const facts = { path, base: await real(path, 'rev-parse', 'HEAD') };
    const context = contextWith({
      git: gitPort,
      runsRoot: join(root, 'as-is-runs'),
      repositoryOf: async () => ok({ repository, project: 'web', checkout: owner }),
    });
    await writeFile(join(path, 'a.txt'), 'two\n');
    await writeFile(join(path, 'new.ts'), 'new\n');
    expect(await recordChanges(context, facts)).toEqual({ ok: true, value: ['a.txt', 'new.ts'] });
    await writeFile(join(path, 'repro.test.ts'), 'written after the checks\n');
    expect((await treeOf(context)(facts, signal)).ok).toBe(true);
    const borrow = borrowOf(context);
    expect(await borrow({ runId: retry, step: 'verify' }, facts)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await real(path, 'status', '--porcelain')).toBe('M a.txt\n?? new.ts');
    await writeFile(join(path, 'fixed.ts'), 'the retry wrote it\n');
    await borrow({ runId: retry, step: 'verify' }, facts);
    expect(await readFile(join(path, 'fixed.ts'), 'utf8')).toBe('the retry wrote it\n');
  });
});

describe('the review rounds in a real checkout', () => {
  test('saves two rounds, diffs and scans the second against the first, lists both for the push, and puts a retry from the checks back at the round its stage saved, once', async () => {
    const owner = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000b1');
    const retry = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000b2');
    const path = join(root, 'real', owner);
    await mkdir(path, { recursive: true });
    await real(path, 'init', '--quiet');
    await writeFile(join(path, 'a.txt'), 'one\n');
    await real(path, 'add', '--all');
    const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid'];
    await real(path, ...identity, 'commit', '--quiet', '-m', 'base');
    const start = await real(path, 'rev-parse', 'HEAD');
    const at = { resumeAt: start };
    const context = contextWith({
      git: gitPort,
      repositoryOf: async () =>
        ok({ repository, project: 'web', checkout: owner, resumeAt: at.resumeAt }),
    });
    const facts = { path, base: start };
    const [tree, save, scan] = [treeOf(context), saveOf(context), scanOf(context, [])];
    await writeFile(join(path, 'a.txt'), 'two\n');
    await writeFile(join(path, 'b.txt'), 'new\n');
    const first = await tree(facts, signal);
    if (!first.ok) throw new Error('the first round could not be read');
    const one = await save(
      facts,
      { message: 'Change', after: start, paths: first.value.changed },
      signal,
    );
    if (!one.ok) throw new Error('the first round was not saved');
    await rm(join(path, 'a.txt'));
    await writeFile(join(path, 'b.txt'), 'newer\n');
    await writeFile(join(path, 'c.txt'), 'c\n');
    const since = { path, base: one.value };
    const second = await tree(since, signal);
    if (!second.ok) throw new Error('the second round could not be read');
    expect(second.value.changed).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(await scan(since, second.value.changed, signal)).toEqual({ ok: true, value: undefined });
    const message = 'Code review fixes (pass 1)';
    const two = await save(
      facts,
      { message, after: one.value, paths: second.value.changed },
      signal,
    );
    if (!two.ok) throw new Error('the second round was not saved');
    const pushed = await historyOf(context)(facts, two.value, signal);
    expect(pushed.ok ? pushed.value.map(shown) : pushed).toEqual([
      {
        message: 'Change',
        files: [
          ['a.txt', 'two\n'],
          ['b.txt', 'new\n'],
        ],
      },
      {
        message,
        files: [
          ['a.txt', null],
          ['b.txt', 'newer\n'],
          ['c.txt', 'c\n'],
        ],
      },
    ]);
    await writeFile(join(path, 'c.txt'), 'left\n');
    const three = await save(
      facts,
      { message: 'pass 2', after: two.value, paths: ['c.txt'] },
      signal,
    );
    expect(three.ok).toBe(true);
    await writeFile(join(path, 'd.txt'), 'untracked\n');
    at.resumeAt = one.value;
    const borrow = borrowOf(context);
    expect(await borrow({ runId: retry, step: 'verify' }, facts)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await real(path, 'rev-parse', 'HEAD', 'refs/edgar/saved')).toBe(
      `${one.value}\n${one.value}`,
    );
    const checked = await tree(facts, signal);
    expect(checked.ok ? checked.value.changed : checked).toEqual(['a.txt', 'b.txt']);
    expect(await readFile(join(path, 'b.txt'), 'utf8')).toBe('new\n');
    await writeFile(join(path, 'd.txt'), 'the retry wrote it\n');
    expect(await borrow({ runId: retry, step: 'review' }, facts)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await readFile(join(path, 'd.txt'), 'utf8')).toBe('the retry wrote it\n');
    await rm(join(path, 'd.txt'));
    await writeFile(join(path, 'c.txt'), 'again\n');
    const again = await save(facts, { message, after: one.value, paths: ['c.txt'] }, signal);
    if (!again.ok) throw new Error('the retry round was not saved');
    const resent = await historyOf(context)(facts, again.value, signal);
    expect(resent.ok ? resent.value.map(shown) : resent).toEqual([
      {
        message: 'Change',
        files: [
          ['a.txt', 'two\n'],
          ['b.txt', 'new\n'],
        ],
      },
      { message, files: [['c.txt', 'again\n']] },
    ]);
  });
});
