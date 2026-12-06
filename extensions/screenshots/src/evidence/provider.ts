import {
  badAnswerError,
  describeThrown,
  err,
  fromPromise,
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
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { errors } from '../error';
import type { Built, Lines, Plan, Source } from '../program/shapes';
import { drawn, marks, within } from '../program/site';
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
  if (source.kind !== 'server') return nothing;
  const { folder, program } = source;
  return unseen(folder, copy, { step: 'server', program, late: false });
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

/**
 * Tells whether a folder of the checkout, or one above it, holds the files of a page or the settings of a framework, each folder read once.
 * @param checkout The run's checkout.
 * @param folder The folder, `.` for the top.
 * @param read The folders read so far, with what they hold.
 * @returns True when one does.
 */
async function underPages(
  checkout: string,
  folder: string,
  read: Map<string, boolean>,
): Promise<boolean> {
  const known = read.get(folder);
  if (known !== undefined) return known;
  const names = await fromPromise(() => readdir(join(checkout, folder)), describeThrown);
  const here = names.ok && names.value.some((name) => marks(name));
  const above = dirname(folder);
  const found = here || (folder !== '.' && (await underPages(checkout, above, read)));
  read.set(folder, found);
  return found;
}

/**
 * Keeps the changed files that can draw a page, as many as a plan may name: a script only below a folder that holds the files of a page or the settings of a framework, which are read by their names alone.
 * @param request The change.
 * @returns The files.
 */
async function drawing({ checkout, changedPaths }: EvidenceRequest): Promise<string[]> {
  const kept: string[] = [];
  const read = new Map<string, boolean>();
  let characters = 0;
  for (const path of changedPaths) {
    if (kept.length === planned.files) break;
    const does = drawn(path);
    if (does === 'none') continue;
    if (does === 'script' && !(await underPages(checkout, dirname(path), read))) continue;
    characters += path.length;
    if (characters > planned.characters) break;
    kept.push(path);
  }
  return kept;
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
async function taken(work: Work, changed: string[]): Promise<Result<RunEvidence, ProviderError>> {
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
  const changed = await drawing(work.request);
  if (changed.length === 0) return ok(nothing);
  if (!work.settings.enabled) return ok(untaken(changed, true));
  const evidence = await taken(work, changed);
  if (!evidence.ok || evidence.value.section !== '') return evidence;
  return ok(untaken(changed, false));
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
  };
}
