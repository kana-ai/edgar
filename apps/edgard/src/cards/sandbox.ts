import type { CardPorts, SlotFacts, CheckExit } from '@edgar/extension-workflows';
import {
  badAnswerError,
  describeThrown,
  err,
  fileBytes,
  fromPromise,
  notSentError,
  ok,
  PlainFileName,
  problem,
  SandboxProgram,
  type Problem,
  type ProviderError,
  type Result,
  type SandboxAnswer,
} from '@edgar/core';
import { readWithin } from '@edgar/runtime';
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errors } from '../error';
import { runInUnit, type ChecksContext } from './checks';
import { changeOf, copyOf, targetOf, type Copy } from './copies';

/** The most files a program may leave, and the most bytes they may hold together. */
const outputLimits = { files: 60, bytes: 64 * 1024 * 1024 };

/** The mode of a program's output folder: the service user reads what the agent user leaves there. */
const outputMode = 0o775;

/** How long a program waits for a free agent user before it tries once more. */
const busyWait = 30_000;

/** How long closing waits for programs still ending, past which their copy is removed when they do. */
const closeWait = 10_000;

/** The folder of a copy a program's output folders are made in, the one place its unit may write outside the working tree. */
const homeFolder = join('.git', 'edgar-home');

/** How long a sandbox waits, so tests need not. */
interface Waits {
  readonly busy: number;
  readonly close: number;
}

/** One open sandbox: the slot it copies, the paths of its change, its copies, each made once, and what stops its programs when it closes. */
interface Opened {
  readonly context: ChecksContext;
  readonly slot: SlotFacts;
  readonly changedPaths: readonly string[];
  readonly waits: Waits;
  readonly copies: Map<SandboxProgram['copy'], Result<Copy, Problem>>;
  readonly closing: AbortController;
}

/**
 * Reads the files a program left in its output folder, never through a link: one link, folder, hidden file, unreadable file or file over the limits refuses them all.
 * @param copy The copy's folder.
 * @param folder The output folder's name in the copy's home.
 * @param program The program's name.
 * @returns The files, or `error_sandbox_output_refused`.
 */
async function outputOf(
  copy: string,
  folder: string,
  program: string,
): Promise<Result<SandboxAnswer['files'], Problem>> {
  const refused = (reason: string) =>
    err(problem(errors, 'error_sandbox_output_refused', { program, reason }));
  const home = join(copy, homeFolder);
  const listed = await fromPromise(async () => {
    if (!(await lstat(join(home, folder))).isDirectory()) return undefined;
    return readdir(join(home, folder));
  }, describeThrown);
  if (!listed.ok) return refused(listed.error);
  if (listed.value === undefined) return refused('the output folder is not a real folder');
  if (listed.value.length > outputLimits.files)
    return refused(`more than ${outputLimits.files} files`);
  const files: { readonly name: string; readonly contents: Uint8Array }[] = [];
  let bytes = 0;
  for (const name of listed.value) {
    if (!PlainFileName.safeParse(name).success) return refused(`${name} is not a plain file name`);
    const read = await readWithin(home, join(folder, name), fileBytes);
    if (!read.ok) return refused(read.error.message);
    if (read.value === null || read.value.truncated) return refused(`${name} is too large`);
    bytes += read.value.bytes.byteLength;
    if (bytes > outputLimits.bytes)
      return refused(`more than ${outputLimits.bytes} bytes together`);
    files.push({ name, contents: read.value.bytes });
  }
  return ok(files.toSorted((left, right) => (left.name < right.name ? -1 : 1)));
}

/**
 * Writes a program's files into a folder of the copy's git folder, which every unit sees read-only.
 * @param folder The folder.
 * @param program The program.
 * @returns Nothing, or `error_sandbox_program_unwritable`.
 */
async function placed(folder: string, program: SandboxProgram): Promise<Result<void, Problem>> {
  const written = await fromPromise(async () => {
    await mkdir(folder, { recursive: true });
    for (const file of program.files) await writeFile(join(folder, file.name), file.contents);
  }, describeThrown);
  return written.ok
    ? ok(undefined)
    : err(
        problem(errors, 'error_sandbox_program_unwritable', {
          program: program.name,
          reason: written.error,
        }),
      );
}

/**
 * Takes the copy a program asks for, made and set up the first time; a copy that could not be made is not tried again.
 * @param opened The sandbox.
 * @param kind The copy.
 * @param signal Stops its setup.
 * @returns The copy, or why it could not be made.
 */
async function copyFor(opened: Opened, kind: SandboxProgram['copy'], signal: AbortSignal) {
  const kept = opened.copies.get(kind);
  if (kept !== undefined) return kept;
  const { context, slot, changedPaths } = opened;
  const found = await targetOf(context.checkout, slot.path);
  if (!found.ok) return found;
  const { repository, project } = found.value;
  const change = changeOf(context.checkout.git, slot, changedPaths);
  const source = { repository, project, base: slot.base };
  const made = await copyOf(
    context.checkout,
    kind === 'base' ? source : { ...source, change },
    signal,
  );
  opened.copies.set(kind, made);
  return made;
}

/**
 * Runs a program's command in a unit on its copy; when every agent user is busy it waits once and tries again.
 * @param opened The sandbox.
 * @param program The program.
 * @param copy The copy.
 * @param folders Where the program's files are and where its output goes.
 * @param signal Stops it.
 * @returns How it ended, or why it did not run.
 */
async function ended(
  opened: Opened,
  program: SandboxProgram,
  copy: Copy,
  folders: { readonly program: string; readonly output: string },
  signal: AbortSignal,
): Promise<Result<CheckExit, Problem>> {
  const command = {
    name: program.name,
    run: [...program.interpreter, join(folders.program, program.main), ...program.arguments],
    folder: copy.path,
    project: copy.project,
    setup: false,
    timeoutSeconds: program.timeoutSeconds,
    variables: { EDGAR_OUTPUT: folders.output },
    network: program.network === 'none' ? program.network : undefined,
  };
  const exit = await runInUnit(opened.context, command, signal);
  if (exit.ok || exit.error.code !== 'error_check_busy') return exit;
  await Bun.sleep(opened.waits.busy);
  if (signal.aborted) return exit;
  return runInUnit(opened.context, command, signal);
}

/**
 * Removes a copy; one that cannot be removed is only said in the log, and the slot sweep tries it again.
 * @param opened The sandbox.
 * @param copy The copy.
 */
async function removed(opened: Opened, copy: Copy): Promise<void> {
  const gone = await fromPromise(async () => {
    await copy[Symbol.asyncDispose]();
  }, describeThrown);
  if (!gone.ok)
    opened.context.logger.log('warn', 'sandbox copy kept', {
      project: copy.project,
      reason: gone.error,
    });
}

/**
 * Runs one program on its copy and reads what it left.
 * @param opened The sandbox.
 * @param program The program.
 * @param signal Stops it.
 * @returns How it ended with its files, or why it did not run or its files were refused.
 */
async function answered(
  opened: Opened,
  program: SandboxProgram,
  signal: AbortSignal,
): Promise<Result<SandboxAnswer, Problem>> {
  const closed = () => err(problem(errors, 'error_sandbox_closed', { program: program.name }));
  if (signal.aborted) return closed();
  const made = await copyFor(opened, program.copy, signal);
  if (!made.ok) return made;
  const copy = made.value;
  if (opened.closing.signal.aborted) {
    await removed(opened, copy);
    return closed();
  }
  if (!copy.ready)
    return err(
      problem(errors, 'error_sandbox_setup_failed', {
        project: copy.project,
        program: program.name,
      }),
    );
  const id = crypto.randomUUID();
  const output = `output-${id}`;
  const folders = {
    program: join(copy.path, '.git', 'edgar-programs', id),
    output: join(copy.path, homeFolder, output),
  };
  const ready = await placed(folders.program, program);
  if (!ready.ok) return ready;
  const room = await opened.context.checkout.git.folder(folders.output, outputMode);
  if (!room.ok) return room;
  const exit = await ended(opened, program, copy, folders, signal);
  if (!exit.ok) return exit;
  const files = await outputOf(copy.path, output, program.name);
  if (!files.ok) return files;
  const { exitCode, timedOut } = exit.value;
  return ok({ exitCode, timedOut, output: exit.value.output ?? '', files: files.value });
}

/**
 * Says a problem the way a provider hands its own failures over.
 * @param found The problem.
 * @param program The program's name.
 * @returns The provider error.
 */
function failed(found: Problem, program: string): ProviderError {
  const call = { operation: 'run', target: program };
  return found.code === 'error_sandbox_output_refused'
    ? badAnswerError('sandbox', found, call, undefined)
    : notSentError('sandbox', found, call);
}

/**
 * Stops the programs and takes no more, waits a little for those still ending, and removes the copies; a copy still being set up is removed when that ends.
 * @param opened The sandbox.
 * @param turns The programs still running.
 */
async function close(opened: Opened, turns: readonly Promise<unknown>[]): Promise<void> {
  opened.closing.abort();
  if (turns.length > 0)
    await Promise.race([Promise.allSettled(turns), Bun.sleep(opened.waits.close)]);
  for (const copy of opened.copies.values()) if (copy.ok) await removed(opened, copy.value);
}

/**
 * Builds the port that opens a sandbox on a slot: each program runs in a session unit, with no model token and only its own files and output, on a clean copy of the slot's base or of the base with the change. A copy is made at its first program, with the project's own setup, and kept for the next ones; programs on one copy take turns, since a copy is granted to one agent user at a time.
 * shortcut: two providers that both ask for a copy each make their own; share them if several mounted providers use the sandbox.
 * @param context What the units run with.
 * @param waits How long it waits for a free agent user and for programs to end.
 * @returns The port.
 */
export function sandboxOf(
  context: ChecksContext,
  waits: Waits = { busy: busyWait, close: closeWait },
): CardPorts['sandbox'] {
  return (slot, changedPaths, signal) => {
    const opened: Opened = {
      context,
      slot,
      changedPaths,
      waits,
      copies: new Map(),
      closing: new AbortController(),
    };
    const turns = new Map<SandboxProgram['copy'], Promise<unknown>>();
    return {
      run: async (asked, stop) => {
        const parsed = SandboxProgram.safeParse(asked);
        if (!parsed.success) {
          const reason = parsed.error.issues
            .map((issue) => `${issue.path.map(String).join('.') || '(value)'}: ${issue.message}`)
            .join('; ');
          const found = problem(errors, 'error_sandbox_program_invalid', { reason });
          return err(failed(found, 'unknown'));
        }
        const program = parsed.data;
        const work = () =>
          answered(opened, program, AbortSignal.any([signal, stop, opened.closing.signal]));
        const turn = (turns.get(program.copy) ?? Promise.resolve()).then(work, work);
        turns.set(program.copy, turn);
        const answer = await turn;
        return answer.ok ? answer : err(failed(answer.error, program.name));
      },
      [Symbol.asyncDispose]: () => close(opened, [...turns.values()]),
    };
  };
}
