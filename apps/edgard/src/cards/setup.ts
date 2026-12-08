import type { Project } from '@edgar/configuration';
import {
  describeThrown,
  err,
  fromPromise,
  ok,
  problem,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import type { GitPort } from '@edgar/runtime';
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { errors } from '../error';
import { runInUnit, type UnitContext } from './checks';
import type { RunEnvironments } from './environments';
import type { Toolchain } from './toolchains';

/** Readies a new checkout of a project, resolving nothing once every setup step finished and, for a run's own checkout, its slot environment was acquired, or why not; the signal stops it, and a run's own checkout names its run, which records the tools it was readied with. */
export type Prepare = (
  slot: string,
  project: string,
  signal: AbortSignal,
  run?: RunId,
) => Promise<Result<void, Problem>>;

/** How many lines of a failed setup step's output its problem quotes. */
const quotedLines = 40;

/** One setup step of a project, as its file lists it. */
type SetupStep = Project['file']['setup'][number];

/**
 * Builds the step that runs a project's setup steps on a new checkout, one after another, each in a session unit like a check, with the same launcher and registry tunnel and the project's cache folder, given as EDGAR_PROJECT_CACHE, writable; the checkout is read-only unless the step writes it, as `checkoutStep` says. Caching is each command's own job. The first step that fails stops the setup, logged with the end of its output.
 * @param context What the units run with; without the folder of the project caches nothing runs.
 * @param projects The workspace's projects, which hold the setup steps.
 * @param git Reads the checkout around a step that writes it.
 * @returns The step, which resolves nothing when the project has no setup steps or all of them finished, `error_setup_no_cache_folder` when they cannot run, or the first failed step's problem, `error_setup_failed` for one that exited non-zero or was stopped.
 */
export function setupOf(context: UnitContext, projects: readonly Project[], git: GitPort): Prepare {
  const { logger } = context;
  return async (slot, project, signal) => {
    const steps = projects.find((entry) => entry.file.project.name === project)?.file.setup ?? [];
    if (steps.length === 0) return ok(undefined);
    const reason =
      context.projectCaches === undefined
        ? 'no cache folder is set'
        : await madeFolder(join(context.projectCaches, project));
    if (reason !== undefined) {
      logger.log('warn', 'project setup skipped', { project, reason });
      return err(problem(errors, 'error_setup_no_cache_folder', { project, reason }));
    }
    for (const step of steps) {
      const finished =
        step.writes === 'checkout'
          ? await checkoutStep(context, git, step, slot, project, signal)
          : await stepFinished(context, step, slot, project, signal);
      if (!finished.ok) return finished;
    }
    return ok(undefined);
  };
}

/**
 * Makes a folder with its parents.
 * @param path The folder.
 * @returns Nothing once it exists, or why it could not be made.
 */
async function madeFolder(path: string): Promise<string | undefined> {
  const made = await fromPromise(() => mkdir(path, { recursive: true }), describeThrown);
  return made.ok ? undefined : made.error;
}

/**
 * Runs one setup step in a session unit, none once the signal fired, and logs how it ended.
 * @param context What the unit runs with.
 * @param step The step.
 * @param slot The checkout.
 * @param project The project's name.
 * @param signal Stops the step.
 * @returns Nothing when the step exited 0, `error_setup_failed` with its exit and the end of its output when it did not or was stopped, or why it could not start.
 */
async function stepFinished(
  context: UnitContext,
  step: SetupStep,
  slot: string,
  project: string,
  signal: AbortSignal,
): Promise<Result<void, Problem>> {
  const { logger } = context;
  if (signal.aborted) return err(setupFailed(step, 'stopped', ''));
  const command = {
    name: step.name,
    run: step.run,
    folder: slot,
    project,
    setup: { writes: step.writes ?? 'cache' },
    timeoutSeconds: step.timeout_seconds,
    cwd: step.cwd,
  };
  const exit = await runInUnit(context, command, signal);
  if (!exit.ok) return failed(context, step, project, exit.error);
  if (exit.value.exitCode === 0) {
    logger.log('info', 'project setup finished', { project, step: step.name });
    return ok(undefined);
  }
  const output = exit.value.output ?? '';
  logger.log('warn', 'project setup failed', {
    project,
    step: step.name,
    code: exit.value.exitCode,
    output,
  });
  const code = exit.value.exitCode === null ? 'stopped' : String(exit.value.exitCode);
  return err(setupFailed(step, code, output));
}

/**
 * The problem of a setup step that exited non-zero or was stopped.
 * @param step The step.
 * @param code Its exit code, or `stopped`.
 * @param output The redacted end of its output.
 * @returns The problem, quoting the last lines of the output.
 */
function setupFailed(step: SetupStep, code: string, output: string): Problem {
  const quoted = output.split('\n').slice(-quotedLines).join('\n');
  return problem(errors, 'error_setup_failed', { step: step.name, code, output: quoted || 'none' });
}

/**
 * Runs a step that writes the checkout, read-write like a check: what it creates is added to the checkout's git exclude file, so the run's change never holds it, and it fails, named in the log, when it changed a tracked file; the tracked files are compared with how they stood before the step, never with a clean tree, since a merge may have left them changed.
 * shortcut: the tracked files are compared by their status lines, so a step that changes again a file a merge already left changed is not seen; compare hashes if a step is ever found doing it.
 * @param context What the unit runs with.
 * @param git Reads the checkout.
 * @param step The step.
 * @param slot The checkout.
 * @param project The project's name.
 * @param signal Stops the step.
 * @returns Nothing when the step exited 0 and left the tracked files as they were, or why not.
 */
async function checkoutStep(
  context: UnitContext,
  git: GitPort,
  step: SetupStep,
  slot: string,
  project: string,
  signal: AbortSignal,
): Promise<Result<void, Problem>> {
  const before = await tracked(git, slot);
  if (!before.ok) return failed(context, step, project, before.error);
  const finished = await stepFinished(context, step, slot, project, signal);
  const excluded = await excludeCreated(git, slot);
  if (!excluded.ok) return failed(context, step, project, excluded.error);
  const after = await tracked(git, slot);
  if (!after.ok) return failed(context, step, project, after.error);
  const was = new Set(before.value);
  const is = new Set(after.value);
  const moved = [
    ...after.value.filter((line) => !was.has(line)),
    ...before.value.filter((line) => !is.has(line)),
  ];
  if (moved.length === 0) return finished;
  const paths = [...new Set(moved.map((line) => line.slice(3)))].join(', ');
  const changed = problem(errors, 'error_setup_changed_tracked_files', { step: step.name, paths });
  return failed(context, step, project, changed);
}

/**
 * Logs a setup step that failed for a reason other than its exit code.
 * @param context What logs it.
 * @param step The step.
 * @param project The project's name.
 * @param found Why it failed.
 * @returns The failure, the step's result.
 */
function failed(
  context: UnitContext,
  step: SetupStep,
  project: string,
  found: Problem,
): Result<never, Problem> {
  context.logger.log('warn', 'project setup failed', {
    project,
    step: step.name,
    reason: found.code,
    message: found.message,
  });
  return err(found);
}

/**
 * Reads how the checkout's tracked files stand, one porcelain line each.
 * @param git Reads the checkout.
 * @param slot The checkout.
 * @returns The lines, or why git could not read them.
 */
async function tracked(git: GitPort, slot: string): Promise<Result<string[], Problem>> {
  const status = await git.run(['-C', slot, 'status', '--porcelain', '--untracked-files=no']);
  if (!status.ok) return status;
  return ok(status.value.split('\n').filter((line) => line !== ''));
}

/**
 * Adds each path the checkout holds that git neither tracks nor ignores, a folder once, to the checkout's git exclude file, anchored at the root.
 * @param git Reads the checkout.
 * @param slot The checkout.
 * @returns Nothing, or why it could not.
 */
async function excludeCreated(git: GitPort, slot: string): Promise<Result<void, Problem>> {
  const at = ['-C', slot];
  const listed = await git.run([
    ...at,
    'ls-files',
    '-z',
    '--others',
    '--exclude-standard',
    '--directory',
  ]);
  if (!listed.ok) return listed;
  const created = listed.value.split('\0').filter((path) => path !== '');
  if (created.length === 0) return ok(undefined);
  const where = await git.run([...at, 'rev-parse', '--git-path', 'info/exclude']);
  if (!where.ok) return where;
  const file = resolve(slot, where.value.trim());
  const lines = created.map(excludeLine).join('\n');
  const written = await fromPromise(async () => {
    await mkdir(dirname(file), { recursive: true });
    await appendFile(file, `${lines}\n`);
  }, describeThrown);
  return written.ok
    ? ok(undefined)
    : err(problem(errors, 'error_setup_exclude_unwritable', { path: file, reason: written.error }));
}

/**
 * Writes a path as an exclude line that matches it alone, from the checkout's root: the pattern characters escaped, trailing spaces kept, and a line break, which a line cannot hold, matched by `?`.
 * @param path The path, a folder ending in `/`.
 * @returns The line.
 */
export function excludeLine(path: string): string {
  const escaped = path
    .replace(/[\\*?[]/g, '\\$&')
    .replace(/ +$/, (spaces) => spaces.replaceAll(' ', '\\ '))
    .replace(/\n/g, '?');
  return `/${escaped}`;
}

/**
 * Readies a new checkout: its toolchains first, since setup steps build with them, which never fail the checkout, then its project's setup steps, then, for a run's own checkout, the run's slot environment.
 * @param toolchains Readies the checkout's toolchains.
 * @param setup Runs the project's setup steps.
 * @param environments The runs' slot environments, none on a worker that gives none.
 * @returns The step, which resolves nothing when the setup steps finished and the run's environment, if any, was acquired, else the setup's problem or the acquire's, unchanged, such as `error_slot_environment_busy`.
 */
export function prepareOf(
  toolchains: Toolchain,
  setup: Prepare,
  environments?: RunEnvironments,
): Prepare {
  return async (slot, project, signal, run) => {
    await toolchains(slot, project, run);
    const ready = await setup(slot, project, signal);
    if (!ready.ok || run === undefined || environments === undefined) return ready;
    const acquired = await environments.acquire({ project, runId: run, checkout: slot, signal });
    return acquired.ok ? ok(undefined) : acquired;
  };
}
