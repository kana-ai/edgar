import {
  describeThrown,
  err,
  fromPromise,
  fromThrowing,
  ok,
  type Problem,
  type ProviderError,
  type Result,
  type RunId,
} from '@edgar/core';
import { launcher, unitPrefix, type SessionUnit } from '../sandbox/unit';
import { createHash } from 'node:crypto';
import { binaryMissing, commandTooLarge, failedOutcome, sandboxRefused } from './failure';
import type { RuntimeEvent, TurnOutcome } from './types';

/** A running session process: its stdout lines, the end of its stderr, its exit code, and a kill for its whole group. */
export interface ProcessHandle {
  readonly lines: AsyncIterable<string>;
  readonly stderr: Promise<string>;
  readonly exited: Promise<number>;
  readonly kill: () => Promise<void>;
}

/** Starts one session process; edgard wires it to the session's systemd unit, tests to a recorded stream. */
export type Launch = (command: readonly string[]) => Result<ProcessHandle, ProviderError>;

/** The processes of one session: launch one per turn; stop kills the session's whole process group. */
export interface SessionProcesses {
  readonly launch: Launch;
  readonly stop: () => Promise<void>;
}

/** What one stdout line meant: the events it carries and, on the last line, how the turn ended. */
export interface LineRead {
  readonly events: readonly RuntimeEvent[];
  readonly ended: { readonly outcome: TurnOutcome; readonly failure?: ProviderError } | null;
}

/**
 * Hashes a tool input for the journal.
 * @param input The input.
 * @returns The sha256 in hex.
 */
export function inputSha256(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

/**
 * Resolves when a signal aborts.
 * @param signal The signal.
 * @returns A promise of `stopped`.
 */
export function stopped(signal: AbortSignal): Promise<'stopped'> {
  const { promise, resolve } = Promise.withResolvers<'stopped'>();
  if (signal.aborted) resolve('stopped');
  signal.addEventListener('abort', () => resolve('stopped'), { once: true });
  return promise;
}

/**
 * Splits a byte stream into lines.
 * @param stream The stream.
 * @returns The lines, without their newline.
 */
export async function* splitLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of stream) {
    const parts = (pending + decoder.decode(chunk, { stream: true })).split('\n');
    pending = parts.pop() ?? '';
    yield* parts;
  }
  if (pending !== '') yield pending;
}

/** The most bytes of a session process's stderr kept: its end, where a CLI says why it failed. */
export const stderrLimit = 65_536;

/** What starts a kept stderr whose start was cut. */
export const cutMark = '[the start of stderr was cut]\n';

/**
 * Reads a stream keeping only its last bytes, so a chatty or looping process cannot grow the worker's memory without bound.
 * @param stream The stream.
 * @returns The text of its last `stderrLimit` bytes, after `cutMark` when more came before them.
 */
export async function keepEnd(stream: ReadableStream<Uint8Array>): Promise<string> {
  let kept = Buffer.alloc(0);
  let cut = false;
  for await (const chunk of stream) {
    kept = Buffer.concat([kept, chunk]);
    if (kept.length > stderrLimit) {
      kept = kept.subarray(kept.length - stderrLimit);
      cut = true;
    }
  }
  return cut ? cutMark + kept.toString('utf8') : kept.toString('utf8');
}

/**
 * Spawns a session process with exactly the given environment, in its own process group.
 * @param runtime The runtime, for the failure.
 * @param argv The command, the systemd-run wrapper included.
 * @param environment The whole environment.
 * @returns The process, or `error_runtime_binary_missing` when the program cannot be started.
 */
export function spawnProcess(
  runtime: string,
  argv: readonly string[],
  environment: Readonly<Record<string, string>>,
): Result<ProcessHandle, ProviderError> {
  const spawned = fromThrowing(
    () =>
      Bun.spawn([...argv], {
        env: { ...environment },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        detached: true,
      }),
    (thrown) => binaryMissing(runtime, argv[0] ?? '', thrown),
  );
  if (!spawned.ok) return err(spawned.error);
  const child = spawned.value;
  return ok({
    lines: splitLines(child.stdout),
    stderr: keepEnd(child.stderr),
    exited: child.exited,
    kill: () => {
      fromThrowing(
        () => process.kill(-child.pid, 'SIGKILL'),
        () => undefined,
      );
      return Promise.resolve();
    },
  });
}

/** How long a read, such as a tool install, a version read or a Go module fetch, may run before it is killed. */
const readMilliseconds = 10 * 60_000;

/**
 * Says why a read host command gave no output: killed at its time limit, or its exit code, with the end of what it wrote to stderr.
 * @param ended How it ended: its exit code, whether it was killed at the limit, and the end of its stderr.
 * @returns The reason.
 */
export function readFailure(ended: {
  readonly code: number;
  readonly killed: boolean;
  readonly stderr: string;
}): string {
  const why = ended.killed
    ? `it ran past ${readMilliseconds / 60_000} minutes and was killed`
    : `it exited ${ended.code}`;
  return ended.stderr === '' ? why : `${why}: ${ended.stderr}`;
}

/**
 * Runs one host command and reads its output; a command still running after ten minutes is killed.
 * @param argv The command.
 * @param environment Its environment.
 * @returns The output of a command that exits 0, or why it did not, with the end of what it wrote to stderr.
 */
export async function readCommand(
  argv: readonly string[],
  environment: Readonly<Record<string, string>>,
): Promise<Result<string, string>> {
  const ran = await fromPromise(async () => {
    const child = Bun.spawn([...argv], {
      env: { ...environment },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: readMilliseconds,
      killSignal: 'SIGKILL',
    });
    const [output, stderr] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    const code = await child.exited;
    return { output, stderr: stderr.trim().slice(-2000), code, signalCode: child.signalCode };
  }, describeThrown);
  if (!ran.ok) return ran;
  return readOutcome(ran.value);
}

/** How a read host command ended. Bun's `killed` is true after a normal exit too, so only the signal says the time limit killed it. */
export interface ReadEnded {
  readonly code: number;
  readonly signalCode: NodeJS.Signals | number | null;
  readonly output: string;
  readonly stderr: string;
}

/**
 * Decides what a read host command gave.
 * @param ended How it ended.
 * @returns Its output when it exited 0, or why it did not.
 */
export function readOutcome(ended: ReadEnded): Result<string, string> {
  if (ended.code === 0 && ended.signalCode === null) return ok(ended.output);
  return err(
    readFailure({ code: ended.code, killed: ended.signalCode === 'SIGKILL', stderr: ended.stderr }),
  );
}

/** The most bytes Linux takes in one argument, its terminating zero included (MAX_ARG_STRLEN). */
export const argumentLimit = 131_072;

/** The most bytes a command's arguments may take together: half of Linux's usual 2 MiB for arguments and environment, so the environment always fits. */
const commandLimit = 1_048_576;

/**
 * Finds the part of a command line Linux would refuse: one argument past its limit, or all of them together past the command's.
 * @param command The program and its arguments.
 * @returns The failure, or undefined when the command fits.
 */
function oversized(command: readonly string[]): ProviderError | undefined {
  const encoder = new TextEncoder();
  const sizes = command.map((part) => encoder.encode(part).byteLength + 1);
  const runtime = command[0] ?? 'unknown';
  const largest = Math.max(0, ...sizes);
  if (largest > argumentLimit)
    return commandTooLarge(runtime, 'one argument', largest, argumentLimit);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  return total > commandLimit
    ? commandTooLarge(runtime, 'the whole command', total, commandLimit)
    : undefined;
}

/**
 * Starts one turn's process and drives it; a cancelled or failed launch still ends the turn exactly once.
 * @param processes The session's processes.
 * @param command The turn's command.
 * @param read Reads one stdout line.
 * @param failureOf Classifies an exit without an end line.
 * @param signal Cancels the turn.
 * @returns The events.
 */
export async function* launchTurn(
  processes: SessionProcesses,
  command: readonly string[],
  read: (line: string) => LineRead,
  failureOf: (stderr: string) => ProviderError,
  signal: AbortSignal,
): AsyncGenerator<RuntimeEvent> {
  if (signal.aborted) {
    yield { type: 'turn.ended', outcome: 'cancelled' };
    return;
  }
  const tooLarge = oversized(command);
  if (tooLarge !== undefined) {
    yield { type: 'turn.ended', outcome: 'failed', failure: tooLarge };
    return;
  }
  const launched = processes.launch(command);
  if (!launched.ok) {
    yield { type: 'turn.ended', outcome: 'failed', failure: launched.error };
    return;
  }
  yield* processTurn(launched.value, read, failureOf, signal);
}

/**
 * Drives one turn of a CLI runtime: reads lines into events until the end line, the exit, or a cancel; exactly one `turn.ended`, last.
 * @param handle The process.
 * @param read Reads one stdout line.
 * @param failureOf Classifies an exit without an end line from the process's stderr.
 * @param signal Cancels the turn and kills the process.
 * @returns The events.
 */
export async function* processTurn(
  handle: ProcessHandle,
  read: (line: string) => LineRead,
  failureOf: (stderr: string) => ProviderError,
  signal: AbortSignal,
): AsyncGenerator<RuntimeEvent> {
  const lines = handle.lines[Symbol.asyncIterator]();
  const cancelled = stopped(signal);
  for (;;) {
    const next = signal.aborted ? 'stopped' : await Promise.race([lines.next(), cancelled]);
    if (next === 'stopped') {
      await handle.kill();
      yield { type: 'turn.ended', outcome: 'cancelled' };
      return;
    }
    const meaning = next.done ? null : read(next.value);
    if (meaning !== null) yield* meaning.events;
    const ended = meaning?.ended ?? null;
    if (ended !== null) {
      const failure = ended.failure;
      yield failure === undefined
        ? { type: 'turn.ended', outcome: ended.outcome }
        : { type: 'turn.ended', outcome: failedOutcome(failure), failure };
      return;
    }
    if (next.done) {
      const failure = failureOf(await handle.stderr);
      yield {
        type: 'turn.ended',
        outcome: signal.aborted ? 'cancelled' : failedOutcome(failure),
        failure,
      };
      return;
    }
  }
}

/** Runs one host command, such as systemctl, and resolves its exit code; injected so unit tests stay in process. */
export type RunCommand = (argv: readonly string[]) => Promise<number>;

/**
 * Kills every process of a session unit through the root launcher, which checks the id and treats a unit already gone as stopped; the code is not read, as a failed kill leaves nothing more to try.
 * @param run Runs the command.
 * @param name The unit name.
 * @returns Nothing.
 */
export async function stopUnit(run: RunCommand, name: string): Promise<void> {
  await run(['sudo', '-n', launcher, 'stop', name.slice(unitPrefix.length)]);
}

/**
 * Removes a finished run's slot through the root launcher: a session cut off before the launcher gave its files back leaves them with its agent user, so edgard's own user cannot delete them; the launcher removes only that run's folder under its slot root, and a slot already gone counts as removed.
 * @param run Runs the command.
 * @param runId The run the slot belongs to.
 * @returns Once the slot is gone; rejects when the launcher could not remove it, as a plain folder remove rejects.
 */
export async function removeSlot(run: RunCommand, runId: RunId): Promise<void> {
  const code = await run(['sudo', '-n', launcher, 'remove', runId]);
  if (code !== 0)
    throw new Error(`the session launcher could not remove the slot of ${runId}: exit ${code}`);
}

/** How a session's processes reach its systemd unit. */
export interface UnitWiring {
  readonly runtime: string;
  readonly name: string;
  readonly unitOf: (command: readonly string[]) => Result<SessionUnit, Problem>;
  readonly spawn: (unit: SessionUnit) => Result<ProcessHandle, ProviderError>;
  readonly run: RunCommand;
}

/**
 * Builds a session's processes on its systemd unit: each turn runs inside the unit, and a cancel or a disposal kills the unit, not only the client that started it.
 * @param wiring The unit builder, the spawner and the systemctl runner.
 * @returns The processes.
 */
export function unitProcesses(wiring: UnitWiring): SessionProcesses {
  const stop = (): Promise<void> => stopUnit(wiring.run, wiring.name);
  return {
    launch: (command) => {
      const unit = wiring.unitOf(command);
      if (!unit.ok) return err(sandboxRefused(wiring.runtime, unit.error));
      const spawned = wiring.spawn(unit.value);
      if (!spawned.ok) return spawned;
      const handle = spawned.value;
      return ok({
        ...handle,
        kill: async () => {
          await handle.kill();
          await stop();
        },
      });
    },
    stop,
  };
}
