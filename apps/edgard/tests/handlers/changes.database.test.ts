import { ok, problem } from '@edgar/core';
import { jsonb, type Json } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { errors as runtimeErrors, type GitPort } from '@edgar/runtime';
import { afterAll, describe, expect, test } from 'bun:test';
import { createRunsChanges, createRunsDiff } from '../../src/handlers/changes';
import { createRunsChecks } from '../../src/handlers/checks';
import { contextOf, seedProject, seedRun } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const alpha = await seedProject(database, 'alpha');
const beta = await seedProject(database, 'beta');
const run = await seedRun(database, alpha, { status: 'running' });
const hidden = await seedRun(database, beta, { status: 'running' });
const empty = await seedRun(database, alpha, { status: 'running' });
const gone = await seedRun(database, alpha, { status: 'running' });
const broken = await seedRun(database, alpha, { status: 'running' });
const risked = await seedRun(database, alpha, { status: 'running' });
const base = 'b'.repeat(40);
const slot = { path: '/srv/slots/alpha-1', base };

/**
 * Builds one review round as card.to-pr stores it.
 * @param round The round's number.
 * @param changedPaths The paths it changed.
 * @returns The round.
 */
function roundOf(round: number, changedPaths: string[]) {
  return {
    round,
    changedPaths,
    diffLines: 4,
    fingerprint: { kind: 'computed', value: 'f' },
    upheld: [],
    dropped: [],
    reReviewed: true,
  };
}

/**
 * Inserts a local step whose output is a workflow state.
 * @param runId The run.
 * @param name The step's name.
 * @param seq Its order.
 * @param output Its output.
 * @param iteration Which pass of a step that runs again.
 * @returns Once it is written.
 */
async function stepWith(
  runId: string,
  name: string,
  seq: number,
  output: Json,
  iteration = 0,
): Promise<void> {
  await database
    .insertInto('steps')
    .values({
      run_id: runId,
      name,
      seq,
      stage: 4,
      iteration,
      kind: 'local',
      display: 'hidden',
      max_attempts: 1,
      output: jsonb(output),
    })
    .execute();
}

const state = { input: { card: 'WEB-1' }, failures: [] };
for (const id of [run, hidden]) {
  await stepWith(id, 'verify', 1, {
    ...state,
    slot,
    rounds: [],
    verify: {
      verdict: 'passed',
      checks: [
        { name: 'lint', verdict: 'passed', exitCode: 0 },
        { name: 'test', verdict: 'failed', exitCode: 1 },
      ],
    },
  });
  await stepWith(id, 'review', 2, { ...state, slot, rounds: [roundOf(1, ['src/old.ts'])] });
  await stepWith(id, 'recorded', 3, {
    ...state,
    slot,
    rounds: [roundOf(1, ['src/old.ts']), roundOf(2, ['src/a.ts', 'docs/b.md'])],
  });
  await stepWith(
    id,
    'verify',
    4,
    {
      ...state,
      slot,
      rounds: [roundOf(1, ['src/old.ts']), roundOf(2, ['src/a.ts', 'docs/b.md'])],
      verify: { verdict: 'no_checks', checks: [{ name: 'later', verdict: 'passed', exitCode: 0 }] },
    },
    1,
  );
}
await stepWith(gone, 'recorded', 1, { ...state, rounds: [roundOf(1, ['src/a.ts'])] });
await stepWith(broken, 'verify', 1, { ...state, verify: { verdict: 'maybe', checks: [] } });
await stepWith(risked, 'ready', 1, {
  ...state,
  slot,
  rounds: [
    {
      ...roundOf(1, ['src/a.ts']),
      unreviewed: null,
      risk: { level: 'low', reason: 'A one-line change behind a test.' },
    },
  ],
  verify: { verdict: 'passed', checks: [] },
});

const unified = [
  'diff --git a/src/a.ts b/src/a.ts',
  '@@ -1,1 +1,1 @@',
  '-const a = 1;',
  '+const a = 2;',
  '',
].join('\n');

/**
 * Builds a git port that answers a fixed diff and records every call.
 * @param exists Whether the checkout is still there.
 * @returns The port and its calls.
 */
function fakeGit(exists = true) {
  const calls: (readonly string[])[] = [];
  const git: GitPort = {
    run: async (args) => {
      calls.push(args);
      return ok(unified);
    },
    exists: async () => exists,
    remove: async () => undefined,
    folder: async () => ok(undefined),
    lock: (_path, work) => work(),
  };
  return { git, calls };
}

const viewer = await contextOf('viewer@example.com', {
  default_role: 'none',
  grants: [{ email: 'viewer@example.com', role: 'viewer', project: 'alpha' }],
});
const checks = createRunsChecks({ database });
const changes = createRunsChanges({ database });

describe('runsChecks', () => {
  test("maps the latest verify step's checks, failed first", async () => {
    expect(await checks({ runId: run }, viewer)).toEqual({
      ok: true,
      value: {
        failed: [],
        listed: false,
        passed: [{ id: '1', name: 'later', durationSeconds: 0 }],
      },
    });
  });

  test('answers none before the run verified, and refuses an output of another shape', async () => {
    const answers = [
      await checks({ runId: empty }, viewer),
      await checks({ runId: broken }, viewer),
    ];
    expect(answers).toMatchObject([
      { ok: true, value: { failed: [], passed: [] } },
      { ok: false, error: { code: 'error_step_output_invalid' } },
    ]);
  });
});

describe('runsChanges', () => {
  test("lists the changed paths when the rounds carry fields the list does not read, such as the bouncer's risk", async () => {
    expect(await changes({ runId: risked }, viewer)).toEqual({
      ok: true,
      value: { truncated: false, files: [{ path: 'src/a.ts', added: 0, removed: 0 }] },
    });
  });

  test("lists the latest round's changed paths", async () => {
    expect(await changes({ runId: run }, viewer)).toEqual({
      ok: true,
      value: {
        truncated: false,
        files: [
          { path: 'src/a.ts', added: 0, removed: 0 },
          { path: 'docs/b.md', added: 0, removed: 0 },
        ],
      },
    });
  });
});

describe('runsChanges with the checkout', () => {
  test('counts the lines each file added and removed from the diff against the base', async () => {
    const calls: (readonly string[])[] = [];
    const git: GitPort = {
      run: async (args) => {
        calls.push(args);
        return ok(['4\t1\tsrc/a.ts', '2\t0\tdocs/b.md', '9\t9\tsrc/other.ts', ''].join('\0'));
      },
      exists: async () => true,
      remove: async () => undefined,
      folder: async () => ok(undefined),
      lock: (_path, work) => work(),
    };
    expect(await createRunsChanges({ database, git })({ runId: run }, viewer)).toEqual({
      ok: true,
      value: {
        truncated: false,
        files: [
          { path: 'src/a.ts', added: 4, removed: 1 },
          { path: 'docs/b.md', added: 2, removed: 0 },
        ],
      },
    });
    expect(calls.map((args) => args.slice(2, 6))).toEqual([
      ['diff', '--numstat', '-z', '--no-renames'],
    ]);
  });

  test('counts 0 once the checkout is gone, and still lists the paths', async () => {
    const answer = await createRunsChanges({ database, git: fakeGit(false).git })(
      { runId: run },
      viewer,
    );
    expect(answer).toMatchObject({
      ok: true,
      value: {
        files: [
          { path: 'src/a.ts', added: 0, removed: 0 },
          { path: 'docs/b.md', added: 0, removed: 0 },
        ],
      },
    });
  });
});

describe('runsDiff', () => {
  test('diffs a recorded path against the base in the checkout, as a literal pathspec', async () => {
    const { git, calls } = fakeGit();
    const answer = await createRunsDiff({ database, git })(
      { runId: run, path: './src/../src/a.ts' },
      viewer,
    );
    expect({ answer, calls }).toEqual({
      answer: {
        ok: true,
        value: {
          path: 'src/a.ts',
          truncated: false,
          lines: [
            { kind: 'remove', number: 1, text: 'const a = 1;' },
            { kind: 'add', number: 1, text: 'const a = 2;' },
          ],
        },
      },
      calls: [
        [
          '-C',
          slot.path,
          '--literal-pathspecs',
          'diff',
          '--no-color',
          '--no-ext-diff',
          '--no-textconv',
          base,
          '--',
          'src/a.ts',
        ],
      ],
    });
  });

  test.each([
    ['a path that climbs out', '../../.env'],
    ['the encoded climb', '%2e%2e/%2e%2e/.env'],
    ['a path an earlier round recorded', 'src/old.ts'],
    ['a pathspec pattern', 'src/*'],
    ['the checkout itself', '.'],
  ])('refuses %s as not found, without running git', async (_case, path) => {
    const { git, calls } = fakeGit();
    const answer = await createRunsDiff({ database, git })({ runId: run, path }, viewer);
    expect({
      code: answer.ok ? 'ok' : answer.error.code,
      kind: answer.ok ? 'ok' : answer.error.kind,
      calls,
    }).toEqual({
      code: 'error_path_not_recorded',
      kind: 'not_found',
      calls: [],
    });
  });

  test('answers not found once the checkout is gone, or was never recorded', async () => {
    const removed = fakeGit(false);
    const answers = [
      await createRunsDiff({ database, git: removed.git })(
        { runId: run, path: 'src/a.ts' },
        viewer,
      ),
      await createRunsDiff({ database, git: fakeGit().git })(
        { runId: gone, path: 'src/a.ts' },
        viewer,
      ),
    ];
    expect({ answers, calls: removed.calls }).toMatchObject({
      answers: [
        { ok: false, error: { code: 'error_diff_unavailable', kind: 'not_found' } },
        { ok: false, error: { code: 'error_diff_unavailable', kind: 'not_found' } },
      ],
      calls: [],
    });
  });

  test('passes a git failure through', async () => {
    const failing: GitPort = {
      ...fakeGit().git,
      run: async () => ({
        ok: false,
        error: problem(runtimeErrors, 'error_git_failed', {
          operation: 'diff',
          target: 'src/a.ts',
        }),
      }),
    };
    expect(
      await createRunsDiff({ database, git: failing })({ runId: run, path: 'src/a.ts' }, viewer),
    ).toMatchObject({
      ok: false,
      error: { code: 'error_git_failed' },
    });
  });
});

describe('a run in a project the member cannot see', () => {
  test('is not found on every route', async () => {
    const answers = [
      await checks({ runId: hidden }, viewer),
      await changes({ runId: hidden }, viewer),
      await createRunsDiff({ database, git: fakeGit().git })(
        { runId: hidden, path: 'src/a.ts' },
        viewer,
      ),
    ];
    expect(answers.map((answer) => (answer.ok ? 'ok' : answer.error.code))).toEqual([
      'error_run_not_found',
      'error_run_not_found',
      'error_run_not_found',
    ]);
  });
});
