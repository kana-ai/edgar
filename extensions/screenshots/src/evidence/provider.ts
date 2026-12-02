import {
  badAnswerError,
  err,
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
import { errors } from '../error';
import type { Found, Plan } from '../program/shapes';
import { drawn } from '../program/site';
import { addressOf } from '../program/walk';
import { programSources } from '../source/files';
import { foundOf, lookOf } from './answer';
import { compared, type Looked } from './compare';
import { shown } from './section';

/** Where a host keeps the programs the sandbox runs. */
export interface Programs {
  readonly node: string;
  readonly browser: string;
}

/** Where the provider says what went wrong. */
type Log = Pick<Logger, 'warn'>;

/** How long a program may take, in seconds. */
const seconds = { find: 60, look: 240 };

/** The most changed files, and characters of them, a plan names. */
const planned = { files: 4000, characters: 500_000 };

/** Evidence that shows nothing. */
const nothing: RunEvidence = { section: '', files: [] };

/** What one collection works with. */
interface Work {
  readonly programs: Programs;
  readonly log: Log;
  readonly request: EvidenceRequest;
}

/**
 * Runs the program on a copy, with no network.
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
      network: 'none',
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
 * @param site The pages.
 * @returns What was seen.
 */
async function lookedAt(
  work: Work,
  copy: SandboxProgram['copy'],
  site: Extract<Found, { kind: 'site' }>,
): Promise<Result<Looked, ProviderError>> {
  const { root, entries } = site;
  const { browser } = work.programs;
  const answer = await ran(work, copy, { task: 'look', browser, root, entries });
  return answer.ok ? readOf(copy, 'look', answer.value, lookOf) : answer;
}

/**
 * Looks at the base, the change and, when a page differs, the base again, and shows what the change did. A second look that fails leaves the difference unconfirmed.
 * @param work The collection.
 * @param site The pages.
 * @returns The evidence.
 */
async function walkedThrough(
  work: Work,
  site: Extract<Found, { kind: 'site' }>,
): Promise<Result<RunEvidence, ProviderError>> {
  const base = await lookedAt(work, 'base', site);
  if (!base.ok) return base;
  const change = await lookedAt(work, 'change', site);
  if (!change.ok) return change;
  const start = site.root === '.' ? '' : `${site.root}/`;
  const first = work.request.changedPaths
    .filter((path) => path.startsWith(start))
    .map((path) => addressOf(path.slice(start.length)));
  const once = compared(base.value, change.value, undefined, first);
  const full = base.value.full || change.value.full;
  if (!once.some((page) => page.outcome === 'unconfirmed')) return ok(shown(once, full));
  const again = await lookedAt(work, 'base', site);
  if (!again.ok) return ok(shown(once, full));
  return ok(shown(compared(base.value, change.value, again.value, first), full));
}

/**
 * Keeps the changed files that can draw a page, as many as a plan may name.
 * @param changedPaths The changed files.
 * @returns The files.
 */
function drawing(changedPaths: readonly string[]): string[] {
  let characters = 0;
  return changedPaths
    .filter((path) => drawn(path) !== 'none')
    .slice(0, planned.files)
    .filter((path) => {
      characters += path.length;
      return characters <= planned.characters;
    });
}

/**
 * Takes the pictures of the pages a change reaches, before and after. A change with no file that can draw a page runs nothing.
 * @param work The collection.
 * @returns The evidence, or why it could not be taken.
 */
async function collected(work: Work): Promise<Result<RunEvidence, ProviderError>> {
  const changed = drawing(work.request.changedPaths);
  if (changed.length === 0) return ok(nothing);
  const answer = await ran(work, 'change', { task: 'find', changed });
  if (!answer.ok) return answer;
  const found = readOf('change', 'find', answer.value, foundOf);
  if (!found.ok) return found;
  switch (found.value.kind) {
    case 'none':
      return ok(nothing);
    case 'build': {
      const folder = found.value.folder.replaceAll(/[^A-Za-z0-9/._-]/g, '?').slice(0, 80);
      const why = `There is no picture: \`${folder}\` builds its pages, which is not supported yet.`;
      return ok({ section: `### Screenshots\n\n${why}`, files: [] });
    }
    case 'site':
      return walkedThrough(work, found.value);
    default:
      found.value satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Builds the provider that shows the pages a change reaches, before and after.
 * @param programs The programs the sandbox runs.
 * @param log Where it says what went wrong.
 * @returns The provider.
 */
export function screenshots(programs: Programs, log: Log): EvidenceProvider {
  return { collect: (request) => collected({ programs, log, request }) };
}
