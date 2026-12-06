import {
  badAnswerError,
  describeThrown,
  err,
  fromPromise,
  fromThrowing,
  notSentError,
  ok,
  problem,
  type EvidenceProvider,
  type EvidenceRequest,
  type Logger,
  type ProviderError,
  type Result,
  type RunEvidence,
  type SandboxAnswer,
  type SandboxProgram,
} from '@edgar/core';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errors } from '../error';
import type { Built, Lines, Plan, Source } from '../program/shapes';
import {
  drawsWith,
  foldersOf,
  inside,
  isFields,
  marks,
  needing,
  weightOf,
  within,
} from '../program/site';
import { addressOf } from '../program/walk';
import { programSources } from '../source/files';
import { builtOf, foundOf, lookOf } from './answer';
import { compared, type Looked } from './compare';
import { unseen, untaken } from './failure';
import { shown } from './section';
import { Settings } from './settings';

/** Where a host keeps the programs the sandbox runs. */
export interface Programs {
  readonly node: string;
  readonly browser: string;
}

/** Where the provider says what went wrong. */
type Log = Pick<Logger, 'warn'>;

/** How long a program may take, in seconds. */
const seconds = { find: 60, build: 240, look: 200 };

/** The most changed files, and characters of them, a plan names. */
const planned = { files: 4000, characters: 500_000 };

/** Evidence that shows nothing. */
const nothing: RunEvidence = { section: '', files: [] };

/** No lines: a package's own scripts make and serve its pages. */
const noLines: Lines = { prepare: null, serve: null };

/** What one collection works with. */
interface Work {
  readonly programs: Programs;
  readonly log: Log;
  readonly request: EvidenceRequest;
  readonly settings: Settings;
}

/** Where the pages of both copies come from, and the paths of the pages that are shown first, and what a page is called. */
interface Walk {
  readonly base: Source | Gone;
  readonly change: Source | Gone;
  readonly first: readonly string[];
  readonly noun: 'page' | 'story';
}

/** A copy that has no such package. */
type Gone = Extract<Built, { kind: 'gone' }>;

/** What a look at a copy with no such package sees. */
const emptyLook: Looked = { pages: [], pictures: new Map(), full: false, served: true };

/**
 * Runs the program on a copy, with no network unless it builds.
 * @param work The collection.
 * @param copy The copy.
 * @param plan What the program is asked to do.
 * @returns What it left, or why it did not run; a program that failed is logged with what it said.
 */
async function ran(
  { programs, log, request }: Work,
  copy: SandboxProgram['copy'],
  plan: Plan,
): Promise<Result<SandboxAnswer, ProviderError>> {
  const answer = await request.sandbox.run(
    {
      name: plan.task,
      copy,
      network: plan.task === 'build' ? 'registries' : 'none',
      interpreter: [programs.node],
      main: 'main.ts',
      files: [
        ...programSources,
        { name: 'package.json', contents: '{"type":"module"}' },
        { name: 'plan.json', contents: JSON.stringify(plan) },
      ],
      arguments: [],
      timeoutSeconds: seconds[plan.task],
    },
    request.signal,
  );
  if (answer.ok && answer.value.exitCode !== 0) {
    const { exitCode, timedOut, output } = answer.value;
    log.warn('screenshots program failed', {
      run: request.runId,
      task: plan.task,
      copy,
      exitCode: exitCode ?? -1,
      timedOut,
      output,
    });
  }
  return answer;
}

/**
 * Reads what a program left.
 * @param copy The copy it ran on.
 * @param task What it was asked to do.
 * @param answer What it left.
 * @param read Reads it.
 * @returns The value, or the failure when it left nothing or something that is not its own.
 */
function readOf<Value>(
  copy: SandboxProgram['copy'],
  task: Plan['task'],
  answer: SandboxAnswer,
  read: (answer: SandboxAnswer) => Result<Value | undefined, string>,
): Result<Value, ProviderError> {
  const call = { operation: task, target: copy };
  const value = read(answer);
  if (!value.ok) {
    const found = problem(errors, 'error_screenshots_answer_invalid', {
      copy,
      reason: value.error,
    });
    return err(badAnswerError('screenshots', found, call, undefined));
  }
  if (value.value !== undefined) return ok(value.value);
  const reason = answer.timedOut
    ? 'it was stopped'
    : `it ended with ${answer.exitCode ?? 'no code'}`;
  const found = problem(errors, 'error_screenshots_look_failed', { copy, reason });
  return err(notSentError('screenshots', found, call, undefined));
}

/**
 * Looks at the pages of one copy.
 * @param work The collection.
 * @param copy The copy.
 * @param source Where its pages come from.
 * @returns What was seen.
 */
async function lookedAt(
  work: Work,
  copy: SandboxProgram['copy'],
  source: Source | Gone,
): Promise<Result<Looked, ProviderError>> {
  if (source.kind === 'gone' || (source.kind === 'stories' && source.stories.length === 0))
    return ok(emptyLook);
  const { browser } = work.programs;
  const pages = work.settings.pages.map((page) => page.slice(1));
  const answer = await ran(work, copy, { task: 'look', browser, source, pages });
  return answer.ok ? readOf(copy, 'look', answer.value, lookOf) : answer;
}

/**
 * Says that a copy's own server was not ready.
 * @param copy The copy.
 * @param source Where its pages come from.
 * @returns The evidence.
 */
function unready(copy: SandboxProgram['copy'], source: Source | Gone): RunEvidence {
  switch (source.kind) {
    case 'gone':
      return nothing;
    case 'server':
      return unseen(source.folder, copy, { step: 'server', program: source.program, late: false });
    case 'files':
    case 'stories':
      return unseen(source.root, copy, { step: 'served', program: '', late: false });
    default:
      source satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Looks at the base, the change and, when a page differs, the base again, and shows what the change did. A second look that fails leaves the difference unconfirmed.
 * @param work The collection.
 * @param walk Where the pages come from.
 * @returns The evidence.
 */
async function walkedThrough(work: Work, walk: Walk): Promise<Result<RunEvidence, ProviderError>> {
  const base = await lookedAt(work, 'base', walk.base);
  if (!base.ok) return base;
  if (!base.value.served) return ok(unready('base', walk.base));
  const change = await lookedAt(work, 'change', walk.change);
  if (!change.ok) return change;
  if (!change.value.served) return ok(unready('change', walk.change));
  const once = compared(base.value, change.value, undefined, walk.first);
  const full = base.value.full || change.value.full;
  if (!once.some((page) => page.outcome === 'unconfirmed')) return ok(shown(once, full, walk.noun));
  const again = await lookedAt(work, 'base', walk.base);
  if (!again.ok) return ok(shown(once, full, walk.noun));
  return ok(shown(compared(base.value, change.value, again.value, walk.first), full, walk.noun));
}

/**
 * Builds a package on both copies, over the package registries, and looks at what each made.
 * @param work The collection.
 * @param what The package's folder, the story files to show, none for its pages, and the lines its project sets.
 * @returns The evidence, which says why when a build failed.
 */
async function builtThrough(
  work: Work,
  what: { readonly folder: string; readonly stories: readonly string[]; readonly lines: Lines },
): Promise<Result<RunEvidence, ProviderError>> {
  const { folder, stories } = what;
  const made: (Source | Gone)[] = [];
  for (const copy of ['base', 'change'] as const) {
    const answer = await ran(work, copy, { task: 'build', ...what });
    if (!answer.ok) return answer;
    const read = readOf(copy, 'build', answer.value, builtOf);
    if (!read.ok) return read;
    if (read.value.kind === 'failed') {
      const { step, program } = read.value;
      return ok(unseen(folder, copy, { step, program, late: answer.value.timedOut }));
    }
    made.push(read.value);
  }
  const [base, change] = made;
  if (base === undefined || change === undefined) return ok(nothing);
  const told = [change, base].flatMap((made) => (made.kind === 'stories' ? made.stories : []));
  const first = told.map((story) => addressOf(story));
  return walkedThrough(work, { base, change, first, noun: stories.length > 0 ? 'story' : 'page' });
}

/**
 * Lists the addresses of the changed files of a folder, whose pages are shown first.
 * @param work The collection.
 * @param root The folder.
 * @returns The addresses.
 */
function changedIn(work: Work, root: string): string[] {
  return work.request.changedPaths.flatMap((path) => {
    const name = within(root, path);
    return name === undefined ? [] : [addressOf(name)];
  });
}

/** The changed files a collection looks at, and those of them that say why when no picture shows them. */
interface Drawing {
  readonly files: readonly string[];
  readonly telling: readonly string[];
}

/** What one look at the changed files read of the checkout so far: the names in each folder, and whether each package's settings name a package pages are drawn with. */
interface Look {
  readonly names: Map<string, readonly string[]>;
  readonly settings: Map<string, boolean>;
}

/**
 * Reads the names in a folder of the checkout, each folder once.
 * @param checkout The run's checkout.
 * @param folder The folder, `.` for the top.
 * @param look What the look read so far.
 * @returns The names, none when it cannot be read.
 */
async function namesIn(checkout: string, folder: string, look: Look): Promise<readonly string[]> {
  const known = look.names.get(folder);
  if (known !== undefined) return known;
  const names = await fromPromise(() => readdir(join(checkout, folder)), describeThrown);
  const found = names.ok ? names.value : [];
  look.names.set(folder, found);
  return found;
}

/**
 * Says where a script or a picture of the checkout is: below a folder that holds the files of a page, the settings of a framework, or a `package.json` that names one, the top of the repository too, in a package of the workspace that a folder of pages may use, or neither.
 * @param checkout The run's checkout.
 * @param path The file.
 * @param look What the look read so far.
 * @returns Where it is.
 */
async function placed(
  checkout: string,
  path: string,
  look: Look,
): Promise<'pages' | 'package' | 'neither'> {
  let packaged = false;
  for (const folder of foldersOf(path).reverse()) {
    const names = await namesIn(checkout, folder, look);
    const settings = names.includes('package.json');
    if (names.some((name) => marks(name))) return 'pages';
    if (settings && (await drawsPages(checkout, inside(folder, 'package.json'), look)))
      return 'pages';
    packaged ||= folder !== '.' && settings;
  }
  return packaged ? 'package' : 'neither';
}

/**
 * Tells whether the settings of a package name a package that pages are drawn with, such as a framework or its build tool, reading each once in a look.
 * @param checkout The run's checkout.
 * @param path The settings.
 * @param look What the look read so far.
 * @returns True when they do.
 */
async function drawsPages(checkout: string, path: string, look: Look): Promise<boolean> {
  const known = look.settings.get(path);
  if (known !== undefined) return known;
  const draws = await namesDrawing(checkout, path);
  look.settings.set(path, draws);
  return draws;
}

/**
 * Reads the settings of a package and tells whether they name a package that pages are drawn with.
 * @param checkout The run's checkout.
 * @param path The settings.
 * @returns True when they do; settings that cannot be read do not.
 */
async function namesDrawing(checkout: string, path: string): Promise<boolean> {
  const text = await fromPromise(() => readFile(join(checkout, path), 'utf8'), describeThrown);
  const read = text.ok ? fromThrowing((): unknown => JSON.parse(text.value), describeThrown) : text;
  if (!read.ok || !isFields(read.value)) return false;
  const fields = read.value;
  return needing.some((list) => {
    const named = fields[list];
    return isFields(named) && Object.keys(named).some((name) => drawsWith(name));
  });
}

/**
 * Weighs one changed file: whether a collection looks at it, and whether it says why when no picture shows it.
 * @param checkout The run's checkout.
 * @param path The file.
 * @param look What the look read so far.
 * @returns Whether it is looked at and whether it tells.
 */
async function weighed(
  checkout: string,
  path: string,
  look: Look,
): Promise<{ readonly looked: boolean; readonly tells: boolean }> {
  const weight = weightOf(path);
  switch (weight) {
    case 'page':
    case 'setting':
      return { looked: true, tells: true };
    case 'package': {
      const draws = await drawsPages(checkout, path, look);
      return { looked: draws, tells: draws };
    }
    case 'compiler':
      return { looked: true, tells: false };
    case 'loose': {
      const where = await placed(checkout, path, look);
      return { looked: where !== 'neither', tells: where === 'pages' };
    }
    case 'none':
      return { looked: false, tells: false };
    default:
      weight satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Keeps the changed files that can draw a page, as many as a plan may name, and those of them that say why when no picture shows them: a page, the settings of a framework, design tokens, or a script below a folder of pages. A script of a package of the workspace is looked at quietly, and a script or a picture of a program with no page is not looked at.
 * @param checkout The run's checkout.
 * @param changedPaths The changed files.
 * @returns The files.
 */
async function drawing(checkout: string, changedPaths: readonly string[]): Promise<Drawing> {
  const files: string[] = [];
  const telling: string[] = [];
  const look: Look = { names: new Map(), settings: new Map() };
  let characters = 0;
  for (const path of changedPaths) {
    if (files.length === planned.files) break;
    const { looked, tells } = await weighed(checkout, path, look);
    if (!looked) continue;
    characters += path.length;
    if (characters > planned.characters) break;
    files.push(path);
    if (tells) telling.push(path);
  }
  return { files, telling };
}

/**
 * Reads the lines of the shell a project sets for a change to these files.
 * @param settings What the project sets.
 * @param changed The changed files that can draw a page.
 * @returns The lines, or undefined when it sets none or none of the files is in their folder.
 */
function linesFor(
  { folder, prepare, serve }: Settings,
  changed: readonly string[],
): Lines | undefined {
  if (prepare === undefined && serve === undefined) return undefined;
  if (!changed.some((path) => within(folder, path) !== undefined)) return undefined;
  return { prepare: prepare ?? null, serve: serve ?? null };
}

/**
 * Takes the pictures of the pages or stories that show the changed files that can draw a page, before and after.
 * @param work The collection.
 * @param changed The changed files that can draw a page.
 * @returns The evidence, empty when nothing shows them, or why it could not be taken.
 */
async function taken(
  work: Work,
  changed: readonly string[],
): Promise<Result<RunEvidence, ProviderError>> {
  const lines = linesFor(work.settings, changed);
  if (lines !== undefined)
    return builtThrough(work, { folder: work.settings.folder, stories: [], lines });
  const answer = await ran(work, 'change', { task: 'find', changed });
  if (!answer.ok) return answer;
  const found = readOf('change', 'find', answer.value, foundOf);
  if (!found.ok) return found;
  switch (found.value.kind) {
    case 'none':
      return ok(nothing);
    case 'build':
      return builtThrough(work, {
        folder: found.value.folder,
        stories: [],
        lines: noLines,
      });
    case 'stories':
      return builtThrough(work, {
        folder: found.value.folder,
        stories: found.value.stories,
        lines: noLines,
      });
    case 'site': {
      const { root, entries } = found.value;
      const source = { kind: 'files', root, entries, single: false } as const;
      const first = changedIn(work, root);
      return walkedThrough(work, { base: source, change: source, first, noun: 'page' });
    }
    default:
      found.value satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Takes the pictures of the pages a change reaches, before and after. A change with no file that can draw a page runs nothing and says nothing; one that can draw a page always shows pictures or says why there are none, such as a project that turned them off.
 * @param work The collection.
 * @returns The evidence, or why it could not be taken.
 */
async function collected(work: Work): Promise<Result<RunEvidence, ProviderError>> {
  const { files, telling } = await drawing(work.request.checkout, work.request.changedPaths);
  if (files.length === 0) return ok(nothing);
  if (!work.settings.enabled) return ok(untaken(telling, true));
  const evidence = await taken(work, files);
  if (!evidence.ok || evidence.value.section !== '') return evidence;
  return ok(untaken(telling, false));
}

/**
 * Builds the provider that shows the pages a change reaches, before and after.
 * @param programs The programs the sandbox runs.
 * @param log Where it says what went wrong.
 * @returns The provider.
 */
export function screenshots(programs: Programs, log: Log): EvidenceProvider {
  return {
    collect: async (request) => {
      const settings = Settings.safeParse(request.settings);
      if (settings.success) return collected({ programs, log, request, settings: settings.data });
      const [issue] = settings.error.issues;
      const reason = `${issue?.path.map(String).join('.') ?? ''} ${issue?.message ?? ''}`.trim();
      const found = problem(errors, 'error_screenshots_settings_invalid', { reason });
      const call = { operation: 'settings', target: request.repository };
      return err(notSentError('screenshots', found, call, undefined));
    },
    draws: async ({ checkout, paths }) => (await drawing(checkout, paths)).files.length > 0,
  };
}
