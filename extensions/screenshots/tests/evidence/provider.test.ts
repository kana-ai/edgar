import {
  err,
  notSentError,
  ok,
  problem,
  runId,
  type SandboxAnswer,
  SandboxProgram,
  type Sandbox,
} from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { errors } from '../../src/error';
import { screenshots } from '../../src/evidence/provider';

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const other = new Uint8Array([...png, 1]);
const options = { node: '/usr/bin/node', browser: '/usr/bin/browser' };
const site = { kind: 'site', root: 'web', entries: ['index.html', 'a.html'] };

/** One answer of the sandbox, over a program that ended well. */
type Given = Partial<SandboxAnswer>;

/**
 * Turns values into the files a program leaves.
 * @param files The files, JSON for a value that is not bytes.
 * @returns The answer.
 */
function left(files: Readonly<Record<string, unknown>>): Given {
  return {
    files: Object.entries(files).map(([name, value]) => ({
      name,
      contents:
        value instanceof Uint8Array ? value : new TextEncoder().encode(JSON.stringify(value)),
    })),
  };
}

/**
 * Builds what a look leaves.
 * @param pages Each page's picture, or why it has none.
 * @param more What differs in the report.
 * @returns The answer.
 */
function look(
  pages: Readonly<Record<string, Uint8Array | string>>,
  more: Readonly<Record<string, unknown>> = {},
): Given {
  const entries = Object.entries(pages);
  const seen = entries.map(([path, given], index) => ({
    path,
    status: 200,
    picture: typeof given === 'string' ? null : `page-${index + 1}.png`,
    withheld: typeof given === 'string' ? given : null,
    lost: [],
    errors: 0,
  }));
  const pictures = entries.flatMap(([, given], index) =>
    typeof given === 'string' ? [] : [[`page-${index + 1}.png`, given] as const],
  );
  return left({
    'look.json': { pages: seen, texts: {}, full: false, ...more },
    ...Object.fromEntries(pictures),
  });
}

/**
 * Asks the provider about a change, with a sandbox that gives the answers in order.
 * @param answers The answers.
 * @param changedPaths The changed paths.
 * @param signal Stops it.
 * @returns What it gave, the programs it ran and the lines it logged.
 */
async function ask(
  answers: readonly (Given | 'refused')[],
  changedPaths: readonly string[] = ['web/a.html'],
  signal: AbortSignal = new AbortController().signal,
) {
  const ran: SandboxProgram[] = [];
  const lines: unknown[] = [];
  const queue = [...answers];
  const sandbox: Sandbox = {
    run: (program) => {
      ran.push(SandboxProgram.parse(program));
      const next = queue.shift() ?? 'refused';
      const call = { operation: 'run', target: program.name };
      const found = problem(errors, 'error_screenshots_look_failed', { copy: 'base', reason: 'x' });
      return Promise.resolve(
        next === 'refused'
          ? err(notSentError('sandbox', found, call))
          : ok({ exitCode: 0, timedOut: false, output: '', files: [], ...next }),
      );
    },
  };
  const provider = screenshots(options, {
    warn: (message, fields) => {
      lines.push([message, fields]);
    },
  });
  const given = await provider.collect({
    runId: runId.parse('01900000-0000-7000-8000-000000000001'),
    repository: 'octo/example',
    checkout: '/slot',
    changedPaths,
    variables: {},
    sandbox,
    signal,
  });
  return { given, ran, lines };
}

describe('screenshots', () => {
  test('runs nothing and says nothing when no changed file can draw a page', async () => {
    const { given, ran } = await ask([], ['src/a.go', 'README.md']);
    expect(given).toEqual(ok({ section: '', files: [] }));
    expect(ran).toEqual([]);
  });

  test('finds the pages, then looks at the base, the change and the base again, with no network', async () => {
    const base = look({ '/': png, '/a.html': png });
    const { given, ran } = await ask([
      left({ 'found.json': site }),
      base,
      look({ '/': png, '/a.html': other }),
      base,
    ]);
    expect(ran.map((program) => [program.name, program.copy, program.network])).toEqual([
      ['find', 'change', 'none'],
      ['look', 'base', 'none'],
      ['look', 'change', 'none'],
      ['look', 'base', 'none'],
    ]);
    const seconds = ran.reduce((sum, program) => sum + program.timeoutSeconds, 0);
    expect(seconds).toBeLessThan(20 * 60);
    expect(given).toMatchObject({
      ok: true,
      value: {
        files: [
          { name: 'before-1.png', contents: png },
          { name: 'after-1.png', contents: other },
        ],
      },
    });
    expect(given.ok ? given.value.section : '').toContain('1 of 2 pages looks different.');
  });

  test('hands the program its files, its plan and a package that makes them modules, run by the given Node', async () => {
    const { ran } = await ask([left({ 'found.json': site }), look({}), look({})]);
    const [find, first] = ran;
    const named = (name: string) => find?.files.find((file) => file.name === name)?.contents;
    expect(find?.interpreter).toEqual(['/usr/bin/node']);
    expect(find?.main).toBe('main.ts');
    expect(named('main.ts')).toContain('plan.json');
    expect(named('package.json')).toBe('{"type":"module"}');
    expect(JSON.parse(named('plan.json') ?? '')).toEqual({ task: 'find', changed: ['web/a.html'] });
    const plan = first?.files.find((file) => file.name === 'plan.json')?.contents ?? '';
    expect(JSON.parse(plan)).toEqual({
      task: 'look',
      browser: '/usr/bin/browser',
      root: 'web',
      entries: ['index.html', 'a.html'],
    });
  });

  test('does not look at the base again when no page looks different', async () => {
    const { given, ran } = await ask([
      left({ 'found.json': site }),
      look({ '/': png }),
      look({ '/': png }),
    ]);
    expect(ran).toHaveLength(3);
    expect(given.ok ? given.value.section : '').toContain('looks the same as before');
  });

  test('says why when the pages must be built first, and nothing when there are none', async () => {
    const build = await ask([left({ 'found.json': { kind: 'build', folder: 'app' } })]);
    expect(build.given.ok ? build.given.value.section : '').toContain('`app` builds its pages');
    const none = await ask([left({ 'found.json': { kind: 'none' } })]);
    expect(none.given).toEqual(ok({ section: '', files: [] }));
  });

  test('shows what it has when the second look at the base fails or is stopped', async () => {
    const answers = [left({ 'found.json': site }), look({ '/': png }), look({ '/': other })];
    const { given } = await ask([...answers, 'refused']);
    expect(given.ok ? given.value.section : '').toContain('looked at only once');
    const stopped = { ...look({}), timedOut: true, exitCode: null };
    const late = await ask([...answers, stopped]);
    expect(late.given.ok ? late.given.value.section : '').toContain('looked at only once');
  });

  test('takes a stopped look as one that left pages out', async () => {
    const stopped = { ...look({ '/': png }), timedOut: true, exitCode: null };
    const { given } = await ask([
      left({ 'found.json': site }),
      look({ '/': png, '/b': png }),
      stopped,
    ]);
    expect(given.ok ? given.value.section : '').not.toContain('gone');
    expect(given.ok ? given.value.section : '').toContain('the rest were not looked at');
  });

  test('fails with the code when a look leaves nothing, and logs what the program said', async () => {
    const dead = { exitCode: 1, output: 'screenshots: the browser did not start' };
    const { given, lines } = await ask([left({ 'found.json': site }), dead]);
    expect(given).toMatchObject({
      ok: false,
      error: { code: 'error_screenshots_look_failed', provider: 'screenshots' },
    });
    expect(JSON.stringify(lines)).toContain('did not start');
  });

  test('hands over the sandbox failure as it is', async () => {
    expect(await ask(['refused'])).toMatchObject({
      given: { ok: false, error: { provider: 'sandbox' } },
    });
  });

  test('logs a browser that could not draw everything, and still shows what it drew', async () => {
    const base = { ...look({ '/': png }), exitCode: 1, output: 'screenshots: crashed' };
    const { given, lines } = await ask([left({ 'found.json': site }), base, look({ '/': png })]);
    expect(given.ok).toBe(true);
    expect(JSON.stringify(lines)).toContain('crashed');
  });

  test('refuses an answer that is not the program’s', async () => {
    for (const answer of [
      left({ 'found.json': { kind: 'site', root: '../x', entries: ['a.html'] } }),
      left({ 'found.json': { kind: 'site', root: '/etc', entries: ['a.html'] } }),
      left({ 'found.json': { kind: 'site', root: 'web', entries: ['../a.html'] } }),
      left({ 'found.json': { kind: 'other' } }),
      left({ 'found.json': new Uint8Array([123]) }),
    ])
      expect((await ask([answer])).given).toMatchObject({
        ok: false,
        error: { code: 'error_screenshots_answer_invalid' },
      });
    for (const answer of [
      look({ 'no-slash': png }),
      look({ '/': new Uint8Array([1, 2, 3]) }),
      look({ '/': 'something' }),
      left({
        'look.json': {
          pages: [
            { path: '/', status: 200, picture: 'gone.png', withheld: null, lost: [], errors: 0 },
          ],
          texts: {},
          full: false,
        },
      }),
    ])
      expect((await ask([left({ 'found.json': site }), answer])).given).toMatchObject({
        ok: false,
        error: { code: 'error_screenshots_answer_invalid' },
      });
  });

  test('withholds a page whose text holds what looks like a credential', async () => {
    const key = `AKIA${'A'.repeat(16)}`;
    const change = look({ '/': other }, { texts: { '/': `key ${key}` } });
    const { given } = await ask([left({ 'found.json': site }), look({ '/': png }), change]);
    const evidence = given.ok ? given.value : { section: '', files: [] };
    expect(evidence.files).toEqual([]);
    expect(evidence.section).toContain('looks like a credential');
    expect(evidence.section).not.toContain(key);
  });

  test('hands over a long list of changed files within what a program file may hold', async () => {
    const many = Array.from({ length: 60_000 }, (_, index) => `web/${'p'.repeat(300)}${index}.css`);
    const { ran } = await ask([left({ 'found.json': { kind: 'none' } })], many);
    expect(ran).toHaveLength(1);
  });
});
