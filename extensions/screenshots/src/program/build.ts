import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileLimit, jsonOf, listed } from './files.ts';
import { installOf, outputOf, scriptsOf, type Install } from './recipe.ts';
import type { Built } from './shapes.ts';
import { foldersOf, inside } from './site.ts';

/** Runs a command in a folder of the copy, and tells whether it ended well or its program is not there. */
export type Run = (
  program: string,
  arguments_: readonly string[],
  folder: string,
) => Promise<'done' | 'failed' | 'missing'>;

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
 * Installs a package's dependencies, unless the project's own setup did.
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
): Promise<Built | undefined> {
  for (const place of [folder, install.root]) {
    const there = await stat(join(top, place, 'node_modules')).catch(() => undefined);
    if (there !== undefined) return undefined;
  }
  const ended = await run(install.program, install.arguments, install.root);
  if (ended === 'done') return undefined;
  if (ended === 'missing') return { kind: 'failed', step: 'program', program: install.program };
  const step = (await isPrivate(join(top, install.root))) ? 'registry' : 'install';
  return { kind: 'failed', step, program: install.program };
}

/**
 * Makes the pages of one package: installs what it needs, builds it, and finds the pages the build made, else the script that serves them.
 * @param top The copy.
 * @param folder The package's folder.
 * @param run Runs a command.
 * @param say Told which step would have failed, before each.
 * @returns The pages, the script that serves them, or the step that failed.
 */
async function made(
  top: string,
  folder: string,
  run: Run,
  say: (before: Built) => Promise<void>,
): Promise<Built> {
  const install = installOf(await listed(top, fileLimit), folder);
  const { program } = install;
  const { build, serve } = scriptsOf(await jsonOf(join(top, folder, 'package.json')));
  if (!build && serve === undefined) return { kind: 'failed', step: 'page', program };
  await say({ kind: 'failed', step: 'install', program });
  const lacking = await installed(top, folder, install, run);
  if (lacking !== undefined) return lacking;
  if (build) {
    await say({ kind: 'failed', step: 'build', program });
    const before = await marked(top);
    const ended = await run(program, ['run', 'build'], folder);
    if (ended !== 'done')
      return { kind: 'failed', step: ended === 'missing' ? 'program' : 'build', program };
    const output = outputOf(before, await marked(top), folder);
    if (output !== undefined) return { kind: 'files', ...output };
  }
  return serve === undefined
    ? { kind: 'failed', step: 'page', program }
    : { kind: 'server', folder, program, script: serve };
}

/**
 * Makes the pages of a package the way its own scripts do; one that makes no page, such as a library of a workspace, by the packages around it, the nearest first.
 * @param top The copy.
 * @param folder The package's folder.
 * @param run Runs a command.
 * @param say Told which step would have failed, before each, so a build that is stopped still says where.
 * @returns The pages, the script that serves them, that there is no such package, or the step that failed.
 */
export async function built(
  top: string,
  folder: string,
  run: Run,
  say: (before: Built) => Promise<void>,
): Promise<Built> {
  const files = new Set(await listed(top, fileLimit));
  if (!files.has(inside(folder, 'package.json'))) return { kind: 'gone' };
  let first: Built | undefined;
  for (const around of foldersOf(inside(folder, 'package.json')).toReversed()) {
    if (!files.has(inside(around, 'package.json'))) continue;
    const given = await made(top, around, run, say);
    if (given.kind !== 'failed' || given.step !== 'page') return given;
    first ??= given;
  }
  return first ?? { kind: 'gone' };
}
