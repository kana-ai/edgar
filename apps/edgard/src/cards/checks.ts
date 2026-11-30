import type { CardPorts, CheckExit, ProjectCheck, SlotFacts } from '@edgar/extension-workflows';
import {
  err,
  fromPromise,
  describeThrown,
  inside,
  ok,
  problem,
  runId,
  sessionId,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import {
  enforceable,
  redactor,
  sessionUnit,
  stopUnit,
  type HostFacts,
  type UnitLimits,
  registryEnvironment,
  scriptsFolder,
  slotTrust,
  toolchainFolder,
} from '@edgar/runtime';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { errors } from '../error';
import type { Logger } from '../process/logger';
import type { HostEffects } from '../sessions/host';
import { diffOf, readInside, recordChanges, type CheckoutContext } from './checkout';
import type { RunEnvironments, RunVariables } from './environments';
import { placeScripts } from './scripts';

/** What project checks run with: the session root and PATH, the registry tunnel's URL, the Go module cache, the folder of the project caches, the workspace scripts folder, the host's write, run and capture effects, the credential values a failed check's output is redacted of, the host's facts, the checkout, the logger, and the runs' slot environments, none on a worker that gives none. */
export interface ChecksContext {
  readonly sessionRoot: string;
  readonly searchPath: string;
  readonly registryProxyUrl: string;
  readonly goModCache?: string | undefined;
  readonly projectCaches?: string | undefined;
  readonly scripts?: string | undefined;
  readonly effects: Pick<HostEffects, 'write' | 'run' | 'capture'>;
  readonly secrets: readonly string[];
  readonly facts: () => Promise<HostFacts>;
  readonly checkout: CheckoutContext;
  readonly logger: Logger;
  readonly environments?: RunEnvironments | undefined;
}

/** What a project command's unit runs with: the checks context without the checkout. */
export type UnitContext = Omit<ChecksContext, 'checkout'>;

/** One project command for a unit: its name and shell line, the checkout it runs on, its project, whether it is a setup step, which reads the checkout and writes the project's cache, where a check writes the checkout and reads the cache, and, for a check, how many seconds it may run, the repository folder it runs in and the variables of its run's slot environment. */
export interface UnitCommand {
  readonly name: string;
  readonly run: string;
  readonly folder: string;
  readonly project: string;
  readonly setup: boolean;
  readonly timeoutSeconds?: number | undefined;
  readonly cwd?: string | undefined;
  readonly variables?: RunVariables | undefined;
  /** The paths the run's change touched, which a check reads as EDGAR_CHANGED_PATHS; unknown for a setup step or a copy of the base. */
  readonly changed?: readonly string[] | undefined;
}

/** What one check's unit may use by default: an hour, like a CI job, within the session caps; a check's `timeout_seconds` replaces the hour. */
const checkLimits: UnitLimits = {
  memoryMaxBytes: 6 * 1024 ** 3,
  tasksMax: 1024,
  runtimeMaxSeconds: 3600,
};

/** The launcher's exit when every agent user is busy. */
const busyExit = 75;

/** The launcher's exit when it refuses its arguments or the host setup. */
const refusedExit = 64;

/** The most lines of a failed check's output a run keeps, from its end. */
const keptLines = 60;

/** The most bytes of a failed check's output a run keeps, from its end. */
const keptBytes = 8 * 1024;

/** Test files by their folder or their name, as the common runners find them. */
const testPath =
  /(^|\/)(tests?|__tests__|specs?)\/|(^|\/)(test_[^/]+|[^/]+[._-](test|spec)s?\.[^/.]+)$/;

/**
 * Resolves once the signal fires, or at once when it already has.
 * @param signal The step's signal.
 * @returns A promise of "aborted".
 */
function fired(signal: AbortSignal): Promise<'aborted'> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve('aborted');
    signal.addEventListener('abort', () => resolve('aborted'), { once: true });
  });
}

/**
 * Keeps the end of a failed check's output: redacted of the credential values and every key shape the transcripts are, then its last 60 lines, cut to its last 8 KiB at a character boundary.
 * @param output The check's combined output.
 * @param secrets The credential values.
 * @returns The redacted end of the output.
 */
export function outputTail(output: string, secrets: readonly string[]): string {
  const redacted = redactor(secrets)(output);
  const lines = (typeof redacted === 'string' ? redacted : '').trimEnd().split('\n');
  const bytes = Buffer.from(lines.slice(-keptLines).join('\n'), 'utf8');
  let start = Math.max(0, bytes.length - keptBytes);
  while (start < bytes.length && ((bytes[start] ?? 0) & 0xc0) === 0x80) start += 1;
  return bytes.subarray(start).toString('utf8');
}

/**
 * Builds the variables of a project command's unit from nothing: its run's slot environment, under the workspace scripts when there are any, then the slot's toolchains, first on PATH, HOME in the slot's git folder, the slot named safe for git, the registry tunnel, and the project's cache folder when there is one, which a slot environment never replaces.
 * @param context What the unit runs with.
 * @param command The command, its checkout and its run's variables.
 * @param cache The project's cache folder, if any.
 * @returns The variables.
 */
function unitEnvironment(
  context: UnitContext,
  command: UnitCommand,
  cache: string | undefined,
): Readonly<Record<string, string>> {
  const { folder } = command;
  const path = `${toolchainFolder(folder)}:${context.searchPath}`;
  return {
    ...command.variables,
    PATH: context.scripts === undefined ? path : `${scriptsFolder(folder)}:${path}`,
    HOME: join(folder, '.git', 'edgar-home'),
    LANG: 'C.UTF-8',
    TZ: 'UTC',
    EDGAR_AUTOMATED: '1',
    ...slotTrust(folder),
    ...registryEnvironment(context.registryProxyUrl, context.goModCache),
    ...(cache === undefined ? {} : { EDGAR_PROJECT_CACHE: cache }),
    ...(command.changed === undefined ? {} : { EDGAR_CHANGED_PATHS: command.changed.join('\n') }),
  };
}

/**
 * Runs one project command in a session unit on a checkout, through the launcher, with no model token and network only through the registry tunnel, the project's cache folder as EDGAR_PROJECT_CACHE when there is one, and fresh read-only copies of the workspace scripts first on PATH when the workspace names a scripts folder; an aborted step stops the unit, a command that fails keeps the redacted end of its output, and each answer says how many whole seconds the command ran.
 * shortcut: a command that exits 64 or 75 itself reads as a refused launch or a busy pool.
 * @param context The session root, the effects and the host's facts.
 * @param command The command, its checkout and its project.
 * @param signal Stops the command.
 * @returns How the command ended, or why it could not run.
 */
export async function runInUnit(
  context: UnitContext,
  command: UnitCommand,
  signal: AbortSignal,
): Promise<Result<CheckExit, Problem>> {
  const { folder } = command;
  if (context.scripts !== undefined) {
    const placed = await placeScripts(context.scripts, folder);
    if (!placed.ok) return placed;
  }
  const cache =
    context.projectCaches === undefined ? undefined : join(context.projectCaches, command.project);
  const environment = unitEnvironment(context, command, cache);
  const unit = sessionUnit(
    {
      sessionId: sessionId.parse(crypto.randomUUID()),
      slot: folder,
      ...(command.setup && cache !== undefined ? { cache } : {}),
      sessionRoot: context.sessionRoot,
      access: command.setup ? 'read-only' : 'read-write',
      limits: { ...checkLimits, runtimeMaxSeconds: limitOf(command) },
      environment,
      command: ['/bin/sh', '-c', shellLineOf(command)],
    },
    enforceable(await context.facts()),
  );
  if (!unit.ok) return unit;
  const { path, text } = unit.value.environmentFile;
  const written = context.effects.write(path, text);
  if (!written.ok)
    return err(
      problem(errors, 'error_session_environment_unwritable', { path, reason: written.error }),
    );
  const started = performance.now();
  const ran = await Promise.race([
    context.effects.capture(unit.value.argv, undefined, signal),
    fired(signal),
  ]);
  const seconds = Math.round((performance.now() - started) / 1000);
  if (ran === 'aborted') {
    await stopUnit(context.effects.run, unit.value.name);
    return ok({ exitCode: null, timedOut: true, seconds });
  }
  return exitOf(context, command, ran, seconds);
}

/**
 * The seconds a command's unit may run: the check's own timeout, else the hour.
 * @param command The command.
 * @returns The seconds.
 */
function limitOf(command: UnitCommand): number {
  return command.timeoutSeconds ?? checkLimits.runtimeMaxSeconds;
}

/**
 * The shell line of a command, run from its repository folder when it names one; the folder's characters are limited by the project file, so quoting it is enough.
 * @param command The command.
 * @returns The shell line.
 */
function shellLineOf(command: UnitCommand): string {
  return command.cwd === undefined ? command.run : `cd '${command.cwd}' && ${command.run}`;
}

/**
 * Reads how a command's unit ended: a busy pool or a refused launch is a problem, a failure keeps the redacted end of its output, and a failure at its time limit is a timeout.
 * @param context What the unit ran with.
 * @param command The command.
 * @param ran The unit's exit code and output.
 * @param seconds How long it ran.
 * @returns How the command ended, or why it did not run.
 */
function exitOf(
  context: UnitContext,
  command: UnitCommand,
  ran: { readonly code: number; readonly output: string },
  seconds: number,
): Result<CheckExit, Problem> {
  const { code, output } = ran;
  if (code === busyExit) return err(problem(errors, 'error_check_busy', { check: command.name }));
  if (code === refusedExit)
    return err(problem(errors, 'error_check_refused', { check: command.name }));
  const tail =
    code === 0 ? '' : outputTail(output, context.secrets).replaceAll(command.folder, '.');
  const timedOut = code !== 0 && seconds >= limitOf(command);
  return ok({ exitCode: code, timedOut, ...(tail === '' ? {} : { output: tail }), seconds });
}

/**
 * Finds the repository and project of the run a slot belongs to, from the slot's folder name.
 * @param checkout The checkout context.
 * @param path The slot.
 * @returns The run, its repository and its project, or why the slot is not a run's.
 */
async function targetOf(checkout: CheckoutContext, path: string) {
  const run = runId.safeParse(basename(path));
  if (!run.success) return err(problem(errors, 'error_checkout_path_refused', { path }));
  const found = await checkout.repositoryOf(run.data);
  return found.ok ? ok({ ...found.value, run: run.data }) : found;
}

/**
 * Gets the variables of the slot environment of a slot's run, none on a worker that gives none.
 * @param context The checks context.
 * @param target The run and its project.
 * @param checkout The run's checkout.
 * @param signal Stops the acquire.
 * @returns The variables, or `error_slot_environment_failed`.
 */
function variablesOf(
  context: ChecksContext,
  target: { readonly run: RunId; readonly project: string },
  checkout: string,
  signal: AbortSignal,
): Promise<Result<RunVariables, Problem>> {
  const request = { project: target.project, runId: target.run, checkout, signal };
  return context.environments?.acquire(request) ?? Promise.resolve(ok({}));
}

/**
 * Builds the port that runs project checks in session units on the slot, with the variables of the run's slot environment; the first check of each verify records the changed paths first, so files a check writes are never committed, and gets the run's environment, whose failure every check of that verify answers.
 * @param context The checks context.
 * @returns The port.
 */
export function checksOf(context: ChecksContext): CardPorts['checks'] {
  return (slot) => {
    let recording: Promise<Result<readonly string[], Problem>> | undefined;
    let target: ReturnType<typeof targetOf> | undefined;
    let variables: Promise<Result<RunVariables, Problem>> | undefined;
    return async (check, signal) => {
      recording ??= recordChanges(context.checkout, slot);
      const recorded = await recording;
      if (!recorded.ok) return recorded;
      target ??= targetOf(context.checkout, slot.path);
      const found = await target;
      if (!found.ok) return found;
      variables ??= variablesOf(context, found.value, slot.path, signal);
      const acquired = await variables;
      if (!acquired.ok) return acquired;
      const { project } = found.value;
      const command = {
        ...check,
        folder: slot.path,
        project,
        setup: false,
        variables: acquired.value,
        changed: recorded.value,
      };
      const exit = await runInUnit(context, command, signal);
      context.logger.log('info', 'check finished', {
        check: check.name,
        code: exit.ok ? exit.value.exitCode : exit.error.code,
      });
      return exit;
    };
  };
}

/**
 * Copies the change's test files, as the slot holds them, into a copy of the base commit; deleted test files stay as the base has them.
 * shortcut: test files are told by path (a tests folder, or a test or spec name); a project whose tests live elsewhere proves on base without them.
 * @param context The checks context.
 * @param slot The slot.
 * @param copy The base copy's folder.
 * @returns Nothing, or why a file could not be read or copied.
 */
async function copyTests(
  context: ChecksContext,
  slot: SlotFacts,
  copy: string,
): Promise<Result<void, Problem>> {
  const diff = await diffOf(context.checkout.git, slot);
  if (!diff.ok) return diff;
  for (const { path } of diff.value.files.filter((file) => testPath.test(file.path))) {
    const bytes = await readInside(slot.path, path);
    if (!bytes.ok) return bytes;
    if (bytes.value === null || !inside(copy, path)) continue;
    const target = join(copy, path);
    const contents = bytes.value;
    const copied = await fromPromise(async () => {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, contents);
    }, describeThrown);
    if (!copied.ok)
      return err(problem(errors, 'error_checkout_unreadable', { path, reason: copied.error }));
  }
  return ok(undefined);
}

/**
 * Builds the port that runs one test against the base commit's code with the change's test files kept: a copy of the base is made from the mirror as a slot of its own and readied like one, the tests are copied in, the test runs there in a session unit, and the copy is removed. A copy whose setup did not finish runs no test, since a test failing there would prove nothing about the fix.
 * A worker that dies mid-proof leaves the copy in the slots folder, where the slot sweep removes it once it is a day old.
 * @param context The checks context.
 * @returns The port.
 */
export function onBaseOf(context: ChecksContext): CardPorts['onBase'] {
  return (slot, test, signal) =>
    onCopy(context, slot, test, signal, (copy) => copyTests(context, slot, copy));
}

/**
 * Builds the port that runs a project check on a copy of the base commit as it is, made, readied and removed the way the base proof's copy is.
 * shortcut: one copy per failed check; a project with many failing checks pays one setup each.
 * @param context The checks context.
 * @returns The port.
 */
export function baselineOf(context: ChecksContext): CardPorts['baseline'] {
  return (slot) => (check, signal) =>
    onCopy(context, slot, check, signal, async () => ok(undefined));
}

/**
 * Runs a command on a fresh copy of the slot's base commit: the copy is made from the mirror, readied like a slot, filled, run in a session unit with the variables of the run's own slot environment, and removed; a copy whose setup did not finish runs nothing.
 * @param context The checks context.
 * @param slot The slot.
 * @param command The check or test.
 * @param signal Stops it.
 * @param fill Puts what the run needs into the copy.
 * @returns How the command ended, or why it could not run.
 */
async function onCopy(
  context: ChecksContext,
  slot: SlotFacts,
  command: ProjectCheck,
  signal: AbortSignal,
  fill: (copy: string) => Promise<Result<void, Problem>>,
): Promise<Result<CheckExit, Problem>> {
  const found = await targetOf(context.checkout, slot.path);
  if (!found.ok) return found;
  const acquired = await variablesOf(context, found.value, slot.path, signal);
  if (!acquired.ok) return acquired;
  const { repository, project } = found.value;
  const copyId = runId.parse(crypto.randomUUID());
  const made = await context.checkout.slots.create(copyId, repository, slot.base);
  if (!made.ok) return made;
  const copy = made.value.path;
  const ready = (await context.checkout.prepare?.(copy, project, signal)) ?? true;
  const filled = ready
    ? await fill(copy)
    : err(problem(errors, 'error_base_setup_failed', { project }));
  const exit = filled.ok
    ? await runInUnit(
        context,
        { ...command, folder: copy, project, setup: false, variables: acquired.value },
        signal,
      )
    : filled;
  await context.checkout.slots.remove(copyId);
  return exit;
}
