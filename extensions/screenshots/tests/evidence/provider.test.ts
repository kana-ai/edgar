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
import { describe, expect, spyOn, test } from 'bun:test';
import * as files from 'node:fs/promises';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    'look.json': { pages: seen, texts: {}, full: false, served: true, ...more },
    ...Object.fromEntries(pictures),
  });
}

/**
 * Asks the provider about a change, with a sandbox that gives the answers in order.
 * @param answers The answers.
 * @param changedPaths The changed paths.
 * @param checkout The run's checkout.
 * @param settings What the project sets.
 * @returns What it gave, the programs it ran and the lines it logged.
 */
async function ask(
  answers: readonly (Given | 'refused')[],
  changedPaths: readonly string[] = ['web/a.html'],
  checkout = '/nowhere',
  settings: Readonly<Record<string, unknown>> = {},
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
    checkout,
    changedPaths,
    variables: {},
    settings,
    sandbox,
    signal: new AbortController().signal,
  });
  return { given, ran, lines };
}

/**
 * Builds what a build leaves.
 * @param value What it made.
 * @param more What differs from a build that ended well.
 * @returns The answer.
 */
function made(value: unknown, more: Given = {}): Given {
  return { ...left({ 'built.json': value }), ...more };
}

/**
 * Reads the plan a program was given.
 * @param program The program.
 * @returns The plan.
 */
function planIn(program: SandboxProgram | undefined): unknown {
  return JSON.parse(program?.files.find((file) => file.name === 'plan.json')?.contents ?? '');
}

/** The lines of a project that sets none. */
const noLines = { prepare: null, serve: null };

describe('screenshots', () => {
  test('runs nothing and says nothing when no changed file can draw a page', async () => {
    const { given, ran } = await ask([], ['src/a.go', 'README.md']);
    expect(given).toEqual(ok({ section: '', files: [] }));
    expect(ran).toEqual([]);
  });

  test('runs for a changed script only where the files of a page are beside it', async () => {
    const checkout = await mkdtemp(join(tmpdir(), 'screenshots-checkout-'));
    await mkdir(join(checkout, 'src'));
    await mkdir(join(checkout, 'server'));
    await writeFile(join(checkout, 'src/app.component.html'), 'x');
    await writeFile(join(checkout, 'server/main.ts'), 'x');
    const none = [left({ 'found.json': { kind: 'none' } })];
    const beside = await ask(none, ['src/app.component.ts', 'server/main.ts'], checkout);
    expect(planIn(beside.ran[0])).toEqual({ task: 'find', changed: ['src/app.component.ts'] });
    expect((await ask(none, ['server/main.ts', 'gone/a.ts'], checkout)).ran).toEqual([]);
    await rm(checkout, { recursive: true });
  });

  test('runs for a changed script below a folder with the files of a page or the settings of a framework', async () => {
    const checkout = await mkdtemp(join(tmpdir(), 'screenshots-checkout-'));
    await mkdir(join(checkout, 'web/src/lib'), { recursive: true });
    await mkdir(join(checkout, 'site/lib'), { recursive: true });
    await mkdir(join(checkout, 'server'));
    await writeFile(join(checkout, 'web/src/main.tsx'), 'x');
    await writeFile(join(checkout, 'site/next.config.mjs'), 'x');
    await writeFile(join(checkout, 'server/main.ts'), 'x');
    const none = [left({ 'found.json': { kind: 'none' } })];
    const changed = ['web/src/lib/format.ts', 'site/lib/a.ts', 'server/main.ts'];
    const found = await ask(none, changed, checkout);
    expect(planIn(found.ran[0])).toEqual({ task: 'find', changed: changed.slice(0, 2) });
    await rm(checkout, { recursive: true });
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
    expect(planIn(first)).toEqual({
      task: 'look',
      browser: '/usr/bin/browser',
      source: { kind: 'files', root: 'web', entries: ['index.html', 'a.html'], single: false },
      pages: [],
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

  test('says why there is no picture when no page or story shows a change that can draw one', async () => {
    const none = await ask([left({ 'found.json': { kind: 'none' } })], ['web/a.css', 'web/b.css']);
    const section = none.given.ok ? none.given.value.section : '';
    expect(section).toStartWith('### Screenshots\n\nThere is no picture of this change:');
    expect(section).toContain('`web/a.css`');
    expect(section).toContain('no page or story that shows them was found');
    const found = left({
      'found.json': { kind: 'stories', folder: 'app', stories: ['app/z.stories.tsx'] },
    });
    const untold = made({ kind: 'stories', root: 'app/book', stories: [] });
    const told = await ask([found, untold, untold], ['app/z.tsx']);
    expect(told.given.ok ? told.given.value.section : '').toContain('`app/z.tsx`');
  });

  test('runs nothing and says nothing for a script or a picture of a program with no page, whatever the project sets', async () => {
    const checkout = await mkdtemp(join(tmpdir(), 'screenshots-checkout-'));
    await mkdir(join(checkout, 'server'));
    await writeFile(join(checkout, 'package.json'), '{"dependencies":{"express":"5.0.0"}}');
    const backend = ['server/index.js', 'docs/logo.png', 'package.json'];
    for (const settings of [{}, { enabled: false }]) {
      const { given, ran } = await ask([], backend, checkout, settings);
      expect([given, ran]).toEqual([ok({ section: '', files: [] }), []]);
    }
    const compiler = await ask(
      [left({ 'found.json': { kind: 'none' } })],
      ['tsconfig.json'],
      checkout,
    );
    expect([compiler.given, compiler.ran.length]).toEqual([ok({ section: '', files: [] }), 1]);
    await rm(checkout, { recursive: true });
  });

  test('says why there is no picture of design tokens, or of the settings of a package that draws with a framework', async () => {
    const checkout = await mkdtemp(join(tmpdir(), 'screenshots-checkout-'));
    await writeFile(join(checkout, 'package.json'), '{"devDependencies":{"next":"16.0.0"}}');
    const none = [left({ 'found.json': { kind: 'none' } })];
    for (const path of ['packages/tokens/src/color.json', 'package.json']) {
      const { given } = await ask(none, [path], checkout);
      expect(given.ok ? given.value.section : '').toContain(`such as \`${path}\``);
    }
    await rm(checkout, { recursive: true });
  });

  test('tells whether a push to some paths can change its pictures, by the same files it looks at', async () => {
    const checkout = await mkdtemp(join(tmpdir(), 'screenshots-checkout-'));
    await mkdir(join(checkout, 'src/components'), { recursive: true });
    await writeFile(join(checkout, 'src/components/Button.vue'), '<template />');
    const { draws } = screenshots(options, { warn: () => undefined });
    if (draws === undefined) throw new Error('the provider cannot tell');
    const drawing = (paths: readonly string[]) => draws({ checkout, paths });
    expect(await drawing(['src/components/price.ts'])).toBe(true);
    expect(await drawing(['server/api.ts', 'README.md'])).toBe(false);
    await rm(checkout, { recursive: true });
  });

  test('counts a script of an app whose package names a framework as drawing a page, at the top of the repository too', async () => {
    const checkout = await mkdtemp(join(tmpdir(), 'screenshots-checkout-'));
    await mkdir(join(checkout, 'src/components'), { recursive: true });
    await writeFile(join(checkout, 'package.json'), '{"dependencies":{"react":"19.0.0"}}');
    const path = 'src/components/Button.js';
    const { given, ran } = await ask([left({ 'found.json': { kind: 'none' } })], [path], checkout);
    expect(planIn(ran[0])).toEqual({ task: 'find', changed: [path] });
    expect(given.ok ? given.value.section : '').toContain(`such as \`${path}\``);
    await rm(checkout, { recursive: true });
  });

  test('reads the settings of each folder once in a look, however many scripts below it changed', async () => {
    const checkout = await mkdtemp(join(tmpdir(), 'screenshots-checkout-'));
    await mkdir(join(checkout, 'src/components'), { recursive: true });
    await writeFile(join(checkout, 'package.json'), '{"dependencies":{"express":"5.0.0"}}');
    const reads = spyOn(files, 'readFile');
    const paths = ['src/components/a.js', 'src/components/b.js', 'src/c.js'];
    await ask([left({ 'found.json': { kind: 'none' } })], paths, checkout);
    const settings = reads.mock.calls.filter(
      ([path]) => typeof path === 'string' && path.endsWith('package.json'),
    );
    reads.mockRestore();
    expect(settings).toHaveLength(1);
    await rm(checkout, { recursive: true });
  });

  test('looks quietly at a script of a package of the workspace, which a folder of pages may use', async () => {
    const checkout = await mkdtemp(join(tmpdir(), 'screenshots-checkout-'));
    await mkdir(join(checkout, 'packages/format/src'), { recursive: true });
    await writeFile(join(checkout, 'packages/format/package.json'), '{"name":"@x/format"}');
    const none = [left({ 'found.json': { kind: 'none' } })];
    const { given, ran } = await ask(none, ['packages/format/src/price.ts'], checkout);
    expect(planIn(ran[0])).toEqual({ task: 'find', changed: ['packages/format/src/price.ts'] });
    expect(given).toEqual(ok({ section: '', files: [] }));
    await rm(checkout, { recursive: true });
  });

  test('builds both copies over the registries, then looks at what each made with no network', async () => {
    const dist = { kind: 'files', root: 'app/dist', entries: ['index.html'], single: true };
    const server = { kind: 'server', folder: 'app', program: 'npm', script: 'start' };
    const looks = [look({ '/': png }), look({ '/': other }), look({ '/': png })];
    const { given, ran } = await ask([
      left({ 'found.json': { kind: 'build', folder: 'app' } }),
      made(dist),
      made(server),
      ...looks,
    ]);
    expect(ran.map((program) => [program.name, program.copy, program.network])).toEqual([
      ['find', 'change', 'none'],
      ['build', 'base', 'registries'],
      ['build', 'change', 'registries'],
      ['look', 'base', 'none'],
      ['look', 'change', 'none'],
      ['look', 'base', 'none'],
    ]);
    expect(planIn(ran[1])).toEqual({
      task: 'build',
      folder: 'app',
      stories: [],
      lines: noLines,
    });
    expect(planIn(ran[3])).toEqual({
      task: 'look',
      browser: '/usr/bin/browser',
      source: dist,
      pages: [],
    });
    expect(planIn(ran[4])).toMatchObject({ source: server });
    expect(ran.reduce((sum, program) => sum + program.timeoutSeconds, 0)).toBeLessThan(20 * 60);
    expect(given.ok ? given.value.section : '').toContain('1 of 1 page looks different.');
  });

  test('shows every page as new where the base has no such package', async () => {
    const { given, ran } = await ask([
      left({ 'found.json': { kind: 'build', folder: 'app' } }),
      made({ kind: 'gone' }),
      made({ kind: 'server', folder: 'app', program: 'npm', script: 'start' }),
      look({ '/': png }),
    ]);
    expect(ran).toHaveLength(4);
    expect(given.ok ? given.value.section : '').toContain('`/` is new');
  });

  test('says in which copy which step failed, and looks at nothing', async () => {
    const found = left({ 'found.json': { kind: 'build', folder: 'app' } });
    const fine = made({ kind: 'files', root: 'd', entries: ['index.html'], single: true });
    for (const [step, words] of [
      ['program', 'it is built with `pnpm`, which this host does not have'],
      ['registry', 'its packages come from a private registry'],
      ['install', 'its packages could not be installed'],
      ['prepare', 'the line that `prepare` sets for it failed'],
      ['build', 'its build failed'],
      ['page', 'nothing in it makes or serves a page that shows the change'],
    ] as const) {
      const failed = made({ kind: 'failed', step, program: 'pnpm' }, { exitCode: 1 });
      const base = await ask([found, failed]);
      expect(base.ran).toHaveLength(2);
      expect(base.given.ok ? base.given.value.section : '').toBe(
        `### Screenshots\n\nThere is no picture of \`app\`: on the base commit, ${words}.`,
      );
      const change = await ask([found, fine, failed]);
      expect(change.given.ok ? change.given.value.section : '').toContain(
        `with this change, ${words}`,
      );
    }
    const late = made({ kind: 'failed', step: 'install', program: 'npm' }, { timedOut: true });
    const slow = await ask([found, { ...late, exitCode: null }]);
    expect(slow.given.ok ? slow.given.value.section : '').toContain(
      'its packages could not be installed in time',
    );
  });

  test('names the top of the repository in words', async () => {
    const found = left({ 'found.json': { kind: 'build', folder: '.' } });
    const { given } = await ask([found, made({ kind: 'failed', step: 'build', program: 'npm' })]);
    expect(given.ok ? given.value.section : '').toContain(
      'There is no picture of the repository: on the base commit',
    );
  });

  test('says when the project’s own server was not ready', async () => {
    const server = made({ kind: 'server', folder: 'app', program: 'yarn', script: 'dev' });
    const { given, ran } = await ask([
      left({ 'found.json': { kind: 'build', folder: 'app' } }),
      server,
      server,
      look({}, { served: false }),
    ]);
    expect(ran).toHaveLength(4);
    expect(given.ok ? given.value.section : '').toContain(
      'on the base commit, its server ended or was not ready within a minute',
    );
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

  test('says which copy’s server was not ready', async () => {
    const server = made({ kind: 'server', folder: 'app', program: 'npm', script: 'start' });
    const found = left({ 'found.json': { kind: 'build', folder: 'app' } });
    const dead = look({}, { served: false });
    const { given } = await ask([found, server, server, look({ '/': png }), dead]);
    expect(given.ok ? given.value.section : '').toContain('with this change, its server ended');
  });

  test('says why when the pages of a site could not be served', async () => {
    const dead = look({}, { served: false });
    const { given } = await ask([left({ 'found.json': site }), dead]);
    const section = given.ok ? given.value.section : '';
    expect(section).toContain('There is no picture of `web`: on the base commit');
    expect(section).not.toContain('no page or story');
  });

  test('shows the pages whose own file changed first', async () => {
    const root = { kind: 'site', root: 'web', entries: ['index.html', 'z.html'] };
    const before = look({ '/': png, '/z.html': png });
    const after = look({ '/': other, '/z.html': other });
    const answers = [left({ 'found.json': root }), before, after, before];
    const { given } = await ask(answers, ['web/z.html']);
    const section = given.ok ? given.value.section : '';
    expect(section.indexOf('`/z.html` changed')).toBeGreaterThan(0);
    expect(section.indexOf('`/z.html` changed')).toBeLessThan(section.indexOf('`/` changed'));
  });

  test('shows the stories a change reaches, in their order, by their names', async () => {
    const found = left({
      'found.json': { kind: 'stories', folder: 'app', stories: ['app/z.stories.tsx'] },
    });
    const told = made({ kind: 'stories', root: 'app/book', stories: ['z--one', 'a--one'] });
    const before = look({ '/z--one': png, '/a--one': png });
    const after = look({ '/z--one': other, '/a--one': other });
    const { given, ran } = await ask([found, told, told, before, after, before]);
    expect(ran.map((program) => program.name)).toEqual([
      'find',
      'build',
      'build',
      'look',
      'look',
      'look',
    ]);
    const section = given.ok ? given.value.section : '';
    expect(section).toContain('2 of 2 stories look different.');
    expect(section.indexOf('`z--one` changed')).toBeGreaterThan(0);
    expect(section.indexOf('`z--one` changed')).toBeLessThan(section.indexOf('`a--one` changed'));
    const plan: unknown = JSON.parse(
      String(ran[1]?.files.find(({ name }) => name === 'plan.json')?.contents),
    );
    expect(plan).toEqual({
      task: 'build',
      folder: 'app',
      stories: ['app/z.stories.tsx'],
      lines: noLines,
    });
  });

  test('does not look for stories in a copy that has none of them', async () => {
    const found = left({
      'found.json': { kind: 'stories', folder: 'app', stories: ['app/z.stories.tsx'] },
    });
    const none = made({ kind: 'stories', root: 'app/book', stories: [] });
    const told = made({ kind: 'stories', root: 'app/book', stories: ['z--one'] });
    const { given, ran } = await ask([found, none, told, look({ '/z--one': png })]);
    expect(ran).toHaveLength(4);
    expect(given.ok ? given.value.section : '').toContain('`z--one` is new');
  });

  test('refuses an answer that is not the program’s', async () => {
    for (const answer of [
      left({ 'found.json': { kind: 'site', root: '../x', entries: ['a.html'] } }),
      left({ 'found.json': { kind: 'site', root: '/etc', entries: ['a.html'] } }),
      left({ 'found.json': { kind: 'site', root: 'web', entries: ['../a.html'] } }),
      left({ 'found.json': { kind: 'other' } }),
      left({ 'found.json': { kind: 'build', folder: '../app' } }),
      left({ 'found.json': { kind: 'stories', folder: '.', stories: ['../a.stories.ts'] } }),
      left({ 'found.json': { kind: 'stories', folder: '.', stories: Array(11).fill('a.ts') } }),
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

  test('refuses a build answer that is not the program’s', async () => {
    for (const value of [
      { kind: 'files', root: '/etc', entries: ['index.html'], single: true },
      { kind: 'server', folder: 'app', program: 'rm', script: 'start' },
      { kind: 'server', folder: 'app', program: 'npm', script: 'x; y' },
      { kind: 'server', folder: 'app', program: 'sh', script: '' },
      { kind: 'failed', step: 'other', program: 'npm' },
    ])
      expect(
        (await ask([left({ 'found.json': { kind: 'build', folder: 'app' } }), made(value)])).given,
      ).toMatchObject({ ok: false, error: { code: 'error_screenshots_answer_invalid' } });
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

describe('the settings of a project', () => {
  test('turn the pictures off, which a change that can draw a page is told', async () => {
    const { given, ran } = await ask([], ['web/a.html'], '/nowhere', { enabled: false });
    expect(given.ok ? given.value.section : '').toBe(
      '### Screenshots\n\nThere is no picture of this change: the project turns pictures off, and it touches files that can draw a page, such as `web/a.html`.',
    );
    expect(ran).toEqual([]);
    const quiet = await ask([], ['src/a.go'], '/nowhere', { enabled: false });
    expect(quiet.given).toEqual(ok({ section: '', files: [] }));
  });

  test('build and serve a folder with their own lines, without looking for its pages', async () => {
    const server = { kind: 'server', folder: 'app', program: 'sh', script: 'make serve' };
    const settings = { folder: 'app', prepare: 'make ready', serve: 'make serve' };
    const looks = [look({ '/': png }), look({ '/': png })];
    const { given, ran } = await ask(
      [made(server), made(server), ...looks],
      ['api/a.css', 'app/a.html'],
      '/nowhere',
      settings,
    );
    expect(ran.map((program) => program.name)).toEqual(['build', 'build', 'look', 'look']);
    expect(planIn(ran[0])).toEqual({
      task: 'build',
      folder: 'app',
      stories: [],
      lines: { prepare: 'make ready', serve: 'make serve' },
    });
    expect(planIn(ran[2])).toMatchObject({ source: server });
    expect(given.ok ? given.value.section : '').toContain('looks the same as before');
  });

  test('leave a change outside their folder to what is found', async () => {
    const found = left({ 'found.json': { kind: 'none' } });
    const { ran } = await ask([found], ['api/a.css', 'application/a.html'], '/nowhere', {
      folder: 'app',
      serve: 'make serve',
    });
    expect(ran.map((program) => program.name)).toEqual(['find']);
  });

  test('keep the line they leave out empty', async () => {
    const served = await ask([], ['a.html'], '/nowhere', { serve: 'make serve' });
    expect(planIn(served.ran[0])).toMatchObject({
      folder: '.',
      lines: { prepare: null, serve: 'make serve' },
    });
    const ready = await ask([], ['a.html'], '/nowhere', { prepare: 'make ready' });
    expect(planIn(ready.ran[0])).toMatchObject({ lines: { prepare: 'make ready', serve: null } });
  });

  test('name pages to start from', async () => {
    const answers = [left({ 'found.json': site }), look({ '/': png }), look({ '/': png })];
    const { ran } = await ask(answers, ['web/a.html'], '/nowhere', { pages: ['/', '/team/all'] });
    expect(planIn(ran[1])).toMatchObject({ pages: ['', 'team/all'] });
  });

  test('are refused when they are not right, and nothing runs', async () => {
    for (const settings of [
      { other: 1 },
      { enabled: 'no' },
      { folder: 'app' },
      { folder: '/app', serve: 'x' },
      { folder: 'a/../b', serve: 'x' },
      { folder: '..', serve: 'x' },
      { folder: 'a/', serve: 'x' },
      { serve: ' ' },
      { prepare: 'x'.repeat(1001) },
      { pages: ['settings'] },
      { pages: ['/a?b'] },
      { pages: ['//example.com'] },
      { pages: Array.from({ length: 21 }, (_, index) => `/${index}`) },
    ]) {
      const { given, ran } = await ask([], ['web/a.html'], '/nowhere', settings);
      expect(given).toMatchObject({
        ok: false,
        error: { code: 'error_screenshots_settings_invalid', retry: 'permanent' },
      });
      expect(ran).toEqual([]);
    }
  });
});
