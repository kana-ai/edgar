import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { started } from './browser.ts';
import { buildersOf, isFields, listed } from './files.ts';
import { glanced, missedPage } from './page.ts';
import { served } from './server.ts';
import type { Look, Plan } from './shapes.ts';
import { pageLimit, siteOf } from './site.ts';
import { walked } from './walk.ts';

/** The most files of a copy that are listed. */
const fileLimit = 50_000;

/** How long to wait for a page, in milliseconds. */
const waits = { quiet: 500, settle: 10_000, page: 30_000 };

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
 * Reads the plan this program was started with.
 * @param text The plan.
 * @returns The plan, or undefined when it is none.
 */
function planOf(text: string): Plan | undefined {
  const value: unknown = JSON.parse(text);
  if (!isFields(value)) return undefined;
  const { task, changed, browser, root, entries } = value;
  if (task === 'find' && areTexts(changed)) return { task, changed };
  if (task !== 'look' || typeof browser !== 'string' || typeof root !== 'string') return undefined;
  return areTexts(entries) ? { task, browser, root, entries } : undefined;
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
 * Serves the pages of this copy, looks at each and leaves what was seen; a copy without the folder has none.
 * @param plan The plan.
 * @returns Why the browser could not draw everything, or undefined when it did.
 */
async function looked(plan: Extract<Plan, { task: 'look' }>): Promise<string | undefined> {
  const folder = await stat(plan.root).catch(() => undefined);
  if (folder?.isDirectory() !== true) {
    await leave('look.json', { pages: [], texts: {}, full: false });
    return undefined;
  }
  const site = await served(plan.root);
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
  const look = await walked(
    async (path) => {
      const opened = await browser.open();
      if (!opened.ok) {
        hear(opened.reason);
        return missedPage('failed');
      }
      const seen = await glanced(opened.page, site.address, path, waits, hear);
      await opened.close();
      return seen;
    },
    plan.entries,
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
  const files = await listed('.', fileLimit);
  await leave('found.json', siteOf(files, plan.changed, await buildersOf('.', files)));
  process.exit(0);
}
const trouble = await looked(plan);
if (trouble !== undefined) console.error(`screenshots: ${trouble}`);
process.exit(trouble === undefined ? 0 : 1);
