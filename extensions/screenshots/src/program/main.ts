import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { started } from './browser.ts';
import { built } from './build.ts';
import { isFields } from './files.ts';
import { sought } from './find.ts';
import { commanded, launched } from './launch.ts';
import { glanced, missedPage } from './page.ts';
import { served } from './server.ts';
import type { Built, Lines, Look, Plan, Source } from './shapes.ts';
import { pageLimit } from './site.ts';
import { storyAt } from './stories.ts';
import { walked, type Glance } from './walk.ts';

/** How long to wait for a page, in milliseconds. */
const waits = { quiet: 500, settle: 10_000, page: 30_000 };

/** How long to wait for a project's own server, and between two tries, in milliseconds. */
const patience = { ready: 60_000, every: 250 };

/** The most a walk leaves, below what the sandbox hands over. */
const limits = { pages: pageLimit, bytes: 56 * 1024 * 1024, texts: 2 * 1024 * 1024 };

/** The folder whose files the sandbox hands over. */
const output = process.env['EDGAR_OUTPUT'] ?? '';

/**
 * Tells a list of texts from any other value.
 * @param value The value.
 * @returns True for a list of texts.
 */
function areTexts(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/**
 * Reads where the pages come from.
 * @param value The value.
 * @returns The source, or undefined when it is none.
 */
function sourceOf(value: unknown): Source | undefined {
  if (!isFields(value)) return undefined;
  const { kind, root, entries, single, stories, folder, program, script } = value;
  if (kind === 'files' && typeof root === 'string' && areTexts(entries))
    return { kind, root, entries, single: single === true };
  if (kind === 'stories' && typeof root === 'string' && areTexts(stories))
    return { kind, root, stories };
  if (kind !== 'server' || typeof folder !== 'string' || typeof program !== 'string')
    return undefined;
  return typeof script === 'string' ? { kind, folder, program, script } : undefined;
}

/**
 * Reads the lines of the shell a project sets.
 * @param value The value.
 * @returns The lines, or undefined when they are none.
 */
function linesOf(value: unknown): Lines | undefined {
  if (!isFields(value)) return undefined;
  const { prepare, serve } = value;
  if (prepare !== null && typeof prepare !== 'string') return undefined;
  return serve === null || typeof serve === 'string' ? { prepare, serve } : undefined;
}

/**
 * Reads the plan this program was started with.
 * @param text The plan.
 * @returns The plan, or undefined when it is none.
 */
function planOf(text: string): Plan | undefined {
  const value: unknown = JSON.parse(text);
  if (!isFields(value)) return undefined;
  const { task, changed, folder, stories, browser, pages } = value;
  if (task === 'find' && areTexts(changed)) return { task, changed };
  const lines = linesOf(value['lines']);
  if (task === 'build' && typeof folder === 'string' && areTexts(stories))
    return lines === undefined ? undefined : { task, folder, stories, lines };
  const source = sourceOf(value['source']);
  if (task !== 'look' || typeof browser !== 'string' || !areTexts(pages)) return undefined;
  return source === undefined ? undefined : { task, browser, source, pages };
}

/**
 * Leaves an answer whole, so a stopped program never leaves half of one.
 * @param name The file.
 * @param value The answer.
 */
async function leave(name: string, value: unknown): Promise<void> {
  const draft = join(output, `${name}.draft`);
  await writeFile(draft, JSON.stringify(value));
  await rename(draft, join(output, name));
}

/**
 * Serves the pages of this copy.
 * @param source Where they come from.
 * @returns Their address, `gone` when the copy has no such folder, or undefined when the project's own server was not ready.
 */
async function addressed(source: Source): Promise<string | undefined> {
  const folder = source.kind === 'server' ? source.folder : source.root;
  const facts = await stat(folder).catch(() => undefined);
  if (facts?.isDirectory() !== true) return 'gone';
  if (source.kind === 'server') return launched(source.program, source.script, folder, patience);
  return (await served(folder, source.kind === 'files' && source.single)).address;
}

/**
 * Names where a look starts: the pages a project sets first, which stories have none of.
 * @param source Where the pages come from.
 * @param pages The pages a project sets.
 * @returns The files or the stories to start from.
 */
function startsOf(source: Source, pages: readonly string[]): readonly string[] {
  switch (source.kind) {
    case 'files':
      return [...pages, ...source.entries];
    case 'stories':
      return source.stories;
    case 'server':
      return [...pages, 'index.html'];
    default:
      source satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Looks at each page of this copy and leaves what was seen; a copy without the folder has none.
 * @param plan The plan.
 * @returns Why the server was not ready or the browser could not draw everything, or undefined when all went well.
 */
async function looked(plan: Extract<Plan, { task: 'look' }>): Promise<string | undefined> {
  const address = await addressed(plan.source);
  if (address === undefined || address === 'gone') {
    await leave('look.json', { pages: [], texts: {}, full: false, served: address === 'gone' });
    return address === undefined ? 'the server ended or was not ready' : undefined;
  }
  const browser = await started(plan.browser);
  const first = await browser.open();
  if (!first.ok) return first.reason;
  await first.close();
  const keep = {
    picture: (name: string, bytes: Uint8Array) => writeFile(join(output, name), bytes),
    report: (look: Look) => leave('look.json', look),
  };
  let trouble: string | undefined;
  const hear = (reason: string): void => {
    trouble ??= reason;
  };
  const { source } = plan;
  const look = await walked(
    async (path): Promise<Glance> => {
      const opened = await browser.open();
      if (!opened.ok) {
        hear(opened.reason);
        return missedPage('failed');
      }
      const shown = source.kind === 'stories' ? storyAt(path) : path;
      const seen = await glanced(opened.page, address, shown, waits, hear);
      await opened.close();
      return source.kind === 'stories' ? { ...seen, links: [] } : seen;
    },
    startsOf(source, plan.pages),
    keep,
    limits,
  );
  browser.kill();
  await leave('look.json', look);
  return trouble;
}

const plan = planOf(await readFile(join(import.meta.dirname, 'plan.json'), 'utf8'));
if (plan === undefined) throw new Error('the plan is none');
if (plan.task === 'find') {
  await leave('found.json', await sought('.', plan.changed));
  process.exit(0);
}
if (plan.task === 'build') {
  const say = (value: Built): Promise<void> => leave('built.json', value);
  const made = await built('.', plan, commanded, say);
  await say(made);
  process.exit(made.kind === 'failed' ? 1 : 0);
}
const trouble = await looked(plan);
if (trouble !== undefined) console.error(`screenshots: ${trouble}`);
process.exit(trouble === undefined ? 0 : 1);
