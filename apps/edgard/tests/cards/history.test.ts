import { afterAll, describe, expect, test } from 'bun:test';
import { err, ok, problem, runId as runIdSchema, type Problem, type Result } from '@edgar/core';
import { errors as runtimeErrors, type GitPort, type Slots } from '@edgar/runtime';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CheckoutContext } from '../../src/cards/checkout';
import { adoptedCheckout, historyOf, saveOf } from '../../src/cards/history';

const root = await mkdtemp(join(tmpdir(), 'edgar-history-'));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const run = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000a1');
const retry = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000a2');
const base = 'a'.repeat(40);
const after = 'b'.repeat(40);
const made = 'c'.repeat(40);
const earlier = 'd'.repeat(40);
const tree = 'e'.repeat(40);
const slot = { path: join(root, 'slots', run), base };
const store = join(root, 'runs', run, 'history.git');
const signal = new AbortController().signal;
const refused = problem(runtimeErrors, 'error_git_failed', { operation: 'rev-parse', target: 'x' });

/** What one fake git command answers, from its arguments. */
type Answer = (args: readonly string[]) => Result<string, Problem>;

/**
 * Builds a git port that answers each command, named by the first argument the table lists, and logs every call.
 * @param answers The output of each command; a command not listed prints nothing.
 * @returns The port and its calls.
 */
function storeGit(answers: Readonly<Record<string, Answer>>): {
  readonly git: GitPort;
  readonly calls: string[][];
} {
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

/**
 * Answers `rev-parse` as a store would: the tree of a commit, and the last saved commit when there is one.
 * @param trees The tree of each commit.
 * @param last The store's last saved commit, if any.
 * @returns The answer.
 */
function revParse(trees: Readonly<Record<string, string>>, last?: string): Answer {
  return (args) => {
    const asked = args.at(-1) ?? '';
    if (asked === 'refs/edgar/saved') return last === undefined ? err(refused) : ok(`${last}\n`);
    const tree = trees[asked.replace('^{tree}', '')];
    return tree === undefined ? err(refused) : ok(`${tree}\n`);
  };
}

/**
 * Builds a checkout context over a fake git.
 * @param git The git port.
 * @param log Where the logger's lines go.
 * @returns The context.
 */
function contextOf(git: GitPort, log: string[] = []): CheckoutContext {
  const slots: Slots = {
    create: async (runId) => ok({ runId, path: slot.path }),
    check: async (runId) => ok({ runId, path: slot.path }),
    remove: async () => undefined,
    fetchMirror: async () => ok(''),
  };
  return {
    slots,
    git,
    repositoryOf: async () =>
      ok({
        repository: { name: 'octo/web', url: 'https://example.com/octo/web.git' },
        project: 'web',
      }),
    runsRoot: join(root, 'runs'),
    logger: {
      log: (level, message) => {
        log.push(`${level} ${message}`);
      },
    },
  };
}

/**
 * Tells whether every call but the store's making works on the store, never on the checkout's own git.
 * @param calls The calls.
 * @returns Whether they all name the store.
 */
function onStore(calls: readonly (readonly string[])[]): boolean {
  return calls
    .filter((args) => args[0] !== 'init')
    .every(
      (args) => args.includes(`--git-dir=${store}`) && args.includes(`--work-tree=${slot.path}`),
    );
}

describe('the save port', () => {
  const commit = { message: 'Fix it', after, paths: ['src/a.ts', 'old.txt'] };

  test("commits the round's paths in the store on the commit the last round saved, reading nothing of the checkout's own git", async () => {
    const { git, calls } = storeGit({
      'write-tree': () => ok(`${tree}\n`),
      'rev-parse': revParse({ [after]: base }),
      'commit-tree': () => ok(`${made}\n`),
    });
    expect(await saveOf(contextOf(git))(slot, commit, signal)).toEqual({ ok: true, value: made });
    expect(onStore(calls)).toBe(true);
    expect(calls.some((args) => args.includes('HEAD'))).toBe(false);
    expect(calls.find((args) => args.includes('read-tree'))?.at(-1)).toBe(after);
    expect(calls.find((args) => args.includes('add'))?.slice(-4)).toEqual([
      '--all',
      '--',
      'src/a.ts',
      'old.txt',
    ]);
    const committed = calls.find((args) => args.includes('commit-tree')) ?? [];
    expect(committed).toContain('user.name=Edgar');
    expect(committed).toContain('commit.gpgsign=false');
    expect(committed.slice(-5)).toEqual([tree, '-p', after, '-m', 'Fix it']);
    expect(calls.at(-1)?.slice(-3)).toEqual(['update-ref', 'refs/edgar/saved', made]);
    expect(await readFile(join(store, 'objects', 'info', 'alternates'), 'utf8')).toBe(
      `${join(slot.path, '.git', 'objects')}\n`,
    );
  });

  test('makes no commit when the round changed nothing, and gives the commit before back', async () => {
    const { git, calls } = storeGit({
      'write-tree': () => ok(`${tree}\n`),
      'rev-parse': revParse({ [after]: tree }),
    });
    expect(await saveOf(contextOf(git))(slot, commit, signal)).toEqual({ ok: true, value: after });
    expect(calls.some((args) => args.includes('commit-tree'))).toBe(false);
  });

  test('gives back the commit an earlier attempt of the same save made, when it holds this tree on the same commit', async () => {
    const { git, calls } = storeGit({
      'write-tree': () => ok(`${tree}\n`),
      'rev-parse': revParse({ [after]: base, [earlier]: tree }, earlier),
      'rev-list': () => ok(`${earlier} ${after}\n`),
    });
    expect(await saveOf(contextOf(git))(slot, commit, signal)).toEqual({
      ok: true,
      value: earlier,
    });
    expect(calls.some((args) => args.includes('commit-tree'))).toBe(false);
  });

  test('saves on the commit the round started from even when the store saved further, as for a retry from an earlier stage', async () => {
    const { git, calls } = storeGit({
      'write-tree': () => ok(`${tree}\n`),
      'rev-parse': revParse({ [after]: base, [earlier]: base }, earlier),
      'rev-list': () => ok(`${earlier} ${made}\n`),
      'commit-tree': () => ok(`${made}\n`),
    });
    expect(await saveOf(contextOf(git))(slot, commit, signal)).toMatchObject({
      ok: true,
      value: made,
    });
    expect(calls.find((args) => args.includes('commit-tree'))).toContain(after);
  });
});

describe('a retry taking over the checkout', () => {
  test.each([
    ['one save past the commit it starts from to that save', `${earlier} ${after}`, earlier],
    ['two saves past it to the commit it starts from', `${earlier} ${made}`, after],
  ])('puts the files back from a store %s, once', async (_name, parents, target) => {
    const { git, calls } = storeGit({
      'rev-parse': revParse({}, earlier),
      'rev-list': () => ok(`${parents}\n`),
    });
    expect(
      await adoptedCheckout({ git, runsRoot: join(root, 'runs') }, slot.path, retry, after),
    ).toEqual({
      ok: true,
      value: undefined,
    });
    expect(onStore(calls)).toBe(true);
    const words = calls.map((args) => args.slice(5).join(' '));
    expect(words).toContain(`reset --quiet --hard ${target}`);
    expect(words).toContain('clean --quiet --force -d');
    expect(words).toContain(`update-ref refs/edgar/saved ${target}`);
    expect(words.at(-1)).toBe(`config edgar.adopted ${retry}`);
  });

  test.each([
    ['a store that saved nothing past it', revParse({}, after)],
    ['a store that saved nothing at all', revParse({})],
  ])('keeps the files of %s', async (_name, answer) => {
    const { git, calls } = storeGit({ 'rev-parse': answer });
    await adoptedCheckout({ git, runsRoot: join(root, 'runs') }, slot.path, retry, after);
    expect(calls.some((args) => args.includes('reset') || args.includes('clean'))).toBe(false);
  });

  test('leaves a checkout the same retry already took over as it is', async () => {
    const { git, calls } = storeGit({
      config: () => ok(`${retry}\n`),
      'rev-parse': revParse({}, earlier),
      'rev-list': () => ok(`${earlier} ${made}\n`),
    });
    await adoptedCheckout({ git, runsRoot: join(root, 'runs') }, slot.path, retry, after);
    expect(calls.some((args) => args.includes('reset'))).toBe(false);
  });
});

/** The blob git stores for a file holding "hello" and a newline. */
const helloBlob = 'ce013625030ba8dba906f756967f9e9ca394464a';

describe('the history port', () => {
  /**
   * Builds the git of a store holding one saved commit that changes a file and deletes another.
   * @param shown What git prints for the file's blob.
   * @param mode The file's mode.
   * @param status What the checkout's files differ by.
   * @returns The port and its calls.
   */
  function oneCommit(shown: string, mode = '100644', status = ''): ReturnType<typeof storeGit> {
    return storeGit({
      'ls-files': () => ok(status),
      'rev-list': () => ok(`${made}\n`),
      log: () => ok('Fix it\n\n- Ignore the second submit\n\n'),
      'diff-tree': () => ok('src/a.ts\0old.txt\0'),
      'ls-tree': (args) =>
        ok(args.at(-1) === 'src/a.ts' ? `${mode} blob ${helloBlob}\tsrc/a.ts\0` : ''),
      'cat-file': () => ok(shown),
    });
  }

  test('reads each saved commit from the store alone, with its message and its files as the store holds them', async () => {
    const { git, calls } = oneCommit('hello\n');
    expect(await historyOf(contextOf(git))(slot, made, signal)).toEqual({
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
    expect(onStore(calls)).toBe(true);
    expect(calls.find((args) => args.includes('rev-list'))?.at(-1)).toBe(`${base}..${made}`);
  });

  test('keeps the executable mark the store gives a saved file', async () => {
    const { git } = oneCommit('hello\n', '100755');
    expect(await historyOf(contextOf(git))(slot, made, signal)).toMatchObject({
      ok: true,
      value: [{ files: [{ path: 'src/a.ts', executable: true }, { path: 'old.txt' }] }],
    });
  });

  test('reads none when a file is not the bytes the store holds, so the change goes as one commit', async () => {
    const { git } = oneCommit('hell�\n');
    expect(await historyOf(contextOf(git))(slot, made, signal)).toEqual({ ok: true, value: [] });
  });

  test('reads none when a check left files behind, and says so in one line', async () => {
    const log: string[] = [];
    const { git } = oneCommit('hello\n', '100644', 'out/report.txt\0');
    expect(await historyOf(contextOf(git, log))(slot, made, signal)).toEqual({
      ok: true,
      value: [],
    });
    expect(log).toEqual(['warn review rounds sent as one commit']);
  });
});
