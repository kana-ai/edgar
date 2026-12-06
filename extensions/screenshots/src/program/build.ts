import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileLimit, jsonOf, listed, storyScript } from './files.ts';
import { isFields } from './site.ts';
import { bookOf, installOf, outputOf, scriptsOf, type Install } from './recipe.ts';
import type { Built, Lines } from './shapes.ts';
import { shell } from './launch.ts';
import { foldersOf, inside } from './site.ts';
import { toldIn } from './stories.ts';

/** Runs a command in a folder of the copy, and tells whether it ended well or its program is not there. */
export type Run = (
  program: string,
  arguments_: readonly string[],
  folder: string,
) => Promise<'done' | 'failed' | 'missing'>;

/** Hears which step would have failed, before each. */
type Say = (before: Built) => Promise<void>;

/** A step that failed. */
type Failed = Extract<Built, { kind: 'failed' }>;

/** A script that ended well: the program that ran it, and the files before and after it, each with a mark that changes when it is written. */
interface Written {
  readonly kind: 'written';
  readonly program: string;
  readonly before: ReadonlyMap<string, string>;
  readonly after: ReadonlyMap<string, string>;
}

/** The registries a build may reach. */
const open = /^https:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\/?$/;

/**
 * Reads the registries a package's settings name, and tells whether one is not open to everyone.
 * @param folder The folder the settings are in.
 * @returns True when one is private.
 */
async function isPrivate(folder: string): Promise<boolean> {
  const texts = await Promise.all(
    ['.npmrc', '.yarnrc.yml'].map((file) => readFile(join(folder, file), 'utf8').catch(() => '')),
  );
  const named = texts
    .join('\n')
    .matchAll(/(?:registry|npmRegistryServer)\s*[=:]\s*["']?([^"'\s]+)/g);
  return [...named].some(([, address = '']) => !open.test(address));
}

/**
 * Lists the files of the copy, each with a mark that changes when it is written.
 * @param top The copy.
 * @returns The marks.
 */
async function marked(top: string): Promise<ReadonlyMap<string, string>> {
  const marks = new Map<string, string>();
  for (const file of await listed(top, fileLimit)) {
    const facts = await stat(join(top, file)).catch(() => undefined);
    if (facts !== undefined) marks.set(file, `${facts.mtimeMs} ${facts.size}`);
  }
  return marks;
}

/**
 * Reads whether a package has a script.
 * @param folder The package's folder.
 * @param name The script.
 * @returns True when it has.
 */
async function hasScript(folder: string, name: string): Promise<boolean> {
  const read = await jsonOf(join(folder, 'package.json'));
  const scripts = isFields(read) ? read['scripts'] : undefined;
  return isFields(scripts) && typeof scripts[name] === 'string';
}

/**
 * Tells whether something is at a path.
 * @param path The path.
 * @returns True when something is.
 */
async function isThere(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined)) !== undefined;
}

/**
 * Installs a package's dependencies, unless the project's own setup did; Yarn 2 and later leave the prepare script to us.
 * @param top The copy.
 * @param folder The package's folder.
 * @param install How.
 * @param run Runs a command.
 * @returns Why not, or undefined when they are there.
 */
async function installed(
  top: string,
  folder: string,
  install: Install,
  run: Run,
): Promise<Failed | undefined> {
  const { program, root } = install;
  const places = [folder, root].map((place) => isThere(join(top, place, 'node_modules')));
  if (!(await Promise.all(places)).includes(true)) {
    const ended = await run(program, install.arguments, root);
    if (ended === 'missing') return { kind: 'failed', step: 'program', program };
    if (ended === 'failed') {
      const step = (await isPrivate(join(top, root))) ? 'registry' : 'install';
      return { kind: 'failed', step, program };
    }
  }
  const unprepared = program === 'yarn' && (await isThere(join(top, root, '.yarnrc.yml')));
  if (!unprepared || !(await hasScript(join(top, root), 'prepare'))) return undefined;
  const ended = await run(program, ['run', 'prepare'], root);
  return ended === 'done' ? undefined : { kind: 'failed', step: 'build', program };
}

/**
 * Runs the line of the shell that makes a folder's pages ready.
 * @param top The copy.
 * @param folder The folder.
 * @param line The line.
 * @param run Runs a command.
 * @returns The files before and after it, or that it failed.
 */
async function prepared(
  top: string,
  folder: string,
  line: string,
  run: Run,
): Promise<Written | Failed> {
  const before = await marked(top);
  const ended = await run(shell, ['-c', line], folder);
  if (ended !== 'done') return { kind: 'failed', step: 'prepare', program: 'sh' };
  return { kind: 'written', program: 'sh', before, after: await marked(top) };
}

/**
 * Installs what a package needs and runs its script, told which step would have failed, before each.
 * @param top The copy.
 * @param folder The package's folder.
 * @param script The script, if one is to run.
 * @param run Runs a command.
 * @param say Told which step would have failed, before each.
 * @returns The files before and after the script, or the step that failed.
 */
async function scripted(
  top: string,
  folder: string,
  script: string | undefined,
  run: Run,
  say: Say,
): Promise<Written | Failed> {
  const install = installOf(await listed(top, fileLimit), folder);
  const { program } = install;
  await say({ kind: 'failed', step: 'install', program });
  const lacking = await installed(top, folder, install, run);
  if (lacking !== undefined) return lacking;
  if (script === undefined)
    return { kind: 'written', program, before: new Map(), after: new Map() };
  await say({ kind: 'failed', step: 'build', program });
  const before = await marked(top);
  const ended = await run(program, ['run', script], folder);
  if (ended !== 'done')
    return { kind: 'failed', step: ended === 'missing' ? 'program' : 'build', program };
  return { kind: 'written', program, before, after: await marked(top) };
}

/**
 * Makes the pages of one package: builds it and finds the pages the build made, else the script that serves them.
 * @param top The copy.
 * @param folder The package's folder.
 * @param run Runs a command.
 * @param say Told which step would have failed, before each.
 * @returns The pages, the script that serves them, or the step that failed.
 */
async function made(top: string, folder: string, run: Run, say: Say): Promise<Built> {
  const { build, serve } = scriptsOf(await jsonOf(join(top, folder, 'package.json')));
  const { program } = installOf(await listed(top, fileLimit), folder);
  if (!build && serve === undefined) return { kind: 'failed', step: 'page', program };
  const ended = await scripted(top, folder, build ? 'build' : undefined, run, say);
  if (ended.kind === 'failed') return ended;
  const output = outputOf(ended.before, ended.after, folder);
  if (output !== undefined) return { kind: 'files', ...output };
  return serve === undefined
    ? { kind: 'failed', step: 'page', program }
    : { kind: 'server', folder, program, script: serve };
}

/**
 * Builds the stories of a package, and names those of some files.
 * @param top The copy.
 * @param folder The package's folder.
 * @param stories The story files.
 * @param run Runs a command.
 * @param say Told which step would have failed, before each.
 * @returns The stories, that the copy tells none, or the step that failed.
 */
async function told(
  top: string,
  folder: string,
  stories: readonly string[],
  run: Run,
  say: Say,
): Promise<Built> {
  if (!(await hasScript(join(top, folder), storyScript))) return { kind: 'gone' };
  const ended = await scripted(top, folder, storyScript, run, say);
  if (ended.kind === 'failed') return ended;
  const root = bookOf(ended.before, ended.after, folder);
  if (root === undefined) return { kind: 'failed', step: 'page', program: ended.program };
  const index = await jsonOf(join(top, root, 'index.json'));
  return { kind: 'stories', root, stories: toldIn(index, folder, stories) };
}

/**
 * Makes the pages of a folder with the lines its project sets, and the package's own scripts where a line is left out.
 * @param top The copy.
 * @param folder The folder.
 * @param lines The lines.
 * @param run Runs a command.
 * @param say Told which step would have failed, before each.
 * @returns The pages, what serves them, that the copy has no such folder, or the step that failed.
 */
async function lined(
  top: string,
  folder: string,
  { prepare, serve }: Lines,
  run: Run,
  say: Say,
): Promise<Built> {
  if (!(await isThere(join(top, folder)))) return { kind: 'gone' };
  const scripts = scriptsOf(await jsonOf(join(top, folder, 'package.json')));
  if (prepare !== null) await say({ kind: 'failed', step: 'prepare', program: 'sh' });
  const packaged = await isThere(join(top, folder, 'package.json'));
  if (prepare !== null || packaged) {
    const ended =
      prepare === null
        ? await scripted(top, folder, scripts.build ? 'build' : undefined, run, say)
        : await prepared(top, folder, prepare, run);
    if (ended.kind === 'failed') return ended;
    const output = outputOf(ended.before, ended.after, folder);
    if (serve === null && output !== undefined) return { kind: 'files', ...output };
    if (serve === null && scripts.serve !== undefined) {
      const { program } = installOf(await listed(top, fileLimit), folder);
      return { kind: 'server', folder, program, script: scripts.serve };
    }
  }
  return serve === null
    ? { kind: 'failed', step: 'page', program: 'sh' }
    : { kind: 'server', folder, program: 'sh', script: serve };
}

/**
 * Makes the pages of a package the way its own scripts do, or with the lines its project sets, or its stories; one that makes no page, such as a library of a workspace, by the packages around it, the nearest first.
 * @param top The copy.
 * @param what The package's folder, the story files to show, none for its pages, and the lines its project sets.
 * @param run Runs a command.
 * @param say Told which step would have failed, before each, so a build that is stopped still says where.
 * @returns The pages, the script that serves them, that there is no such package, or the step that failed.
 */
export async function built(
  top: string,
  what: { readonly folder: string; readonly stories: readonly string[]; readonly lines: Lines },
  run: Run,
  say: Say,
): Promise<Built> {
  const { folder, stories, lines } = what;
  if (lines.prepare !== null || lines.serve !== null) return lined(top, folder, lines, run, say);
  const files = new Set(await listed(top, fileLimit));
  if (!files.has(inside(folder, 'package.json'))) return { kind: 'gone' };
  if (stories.length > 0) return told(top, folder, stories, run, say);
  let first: Built | undefined;
  for (const around of foldersOf(inside(folder, 'package.json')).toReversed()) {
    if (!files.has(inside(around, 'package.json'))) continue;
    const given = await made(top, around, run, say);
    if (given.kind !== 'failed' || given.step !== 'page') return given;
    first ??= given;
  }
  return first ?? { kind: 'gone' };
}
