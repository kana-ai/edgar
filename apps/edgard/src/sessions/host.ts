import {
  describeThrown,
  err,
  fromPromise,
  fromThrowing,
  ok,
  problem,
  type Problem,
  type ProviderError,
  type Result,
  type RunId,
} from '@edgar/core';
import {
  enforceable,
  readOnlyPaths,
  removeSlot,
  sessionEnvironment,
  sessionUnit,
  spawnProcess,
  stopUnit,
  unitPrefix,
  unitProcesses,
  type HostFacts,
  type ProcessHandle,
  type RunCommand,
  type RuntimeHost,
  type RuntimeName,
  type SessionPipe,
  type SessionSpec,
  type SessionUnit,
  type UnitLimits,
  type UnitProperty,
  toolchainFolder,
} from '@edgar/runtime';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunVariables } from '../cards/environments';
import { errors } from '../error';
import type { ModelProxy } from './proxy';

/** The PATH of the host commands that need only the system, such as the launcher's stop through sudo. */
const systemEnvironment = { PATH: '/usr/bin:/bin' };

/** The host's outside effects a session needs; edgard passes `hostEffects`, tests fakes. */
export interface HostEffects {
  readonly write: (path: string, text: string) => Result<void, string>;
  readonly spawn: (
    runtime: string,
    argv: readonly string[],
    environment: Readonly<Record<string, string>>,
  ) => Result<ProcessHandle, ProviderError>;
  readonly pipe: (
    argv: readonly string[],
    environment: Readonly<Record<string, string>>,
  ) => Result<SessionPipe, Problem>;
  readonly run: RunCommand;
  readonly capture: (
    argv: readonly string[],
    input?: string,
  ) => Promise<{ readonly code: number; readonly output: string }>;
  readonly read: (
    argv: readonly string[],
    environment: Readonly<Record<string, string>>,
  ) => Promise<Result<string, string>>;
}

/** What a runtime host is built from. */
export interface HostDependencies {
  readonly proxy: Pick<ModelProxy, 'tokenOf' | 'baseUrl'>;
  readonly facts: HostFacts;
  readonly sessionRoot: string;
  readonly searchPath: string;
  readonly registryProxyUrl: string;
  readonly goModCache?: string | undefined;
  /** The folder of the project caches, which sessions read their project's folder of. */
  readonly projectCaches?: string | undefined;
  readonly limits: UnitLimits;
  readonly cli: readonly string[];
  readonly effects: HostEffects;
  /** The variables of a run's slot environment that this worker holds, which its sessions get under their own. */
  readonly variables: (run: RunId) => RunVariables;
}

/**
 * Builds the unit of one session command and writes its environment file, which holds the session token, at mode 600; the project's protected paths that exist in the slot as the unit starts are made read-only in it; the variables of the run's slot environment go under the session's own, which they never replace.
 * @param dependencies The proxy, the session root, the limits and the effects.
 * @param properties The unit properties this host enforces.
 * @param spec The session.
 * @param command The command.
 * @returns The unit, ready to spawn, or why it cannot run.
 */
function preparedUnit(
  dependencies: HostDependencies,
  properties: ReadonlySet<UnitProperty>,
  spec: SessionSpec,
  command: readonly string[],
): Result<SessionUnit, Problem> {
  const token = dependencies.proxy.tokenOf(spec.sessionId);
  if (token === undefined)
    return err(problem(errors, 'error_session_closed', { session: spec.sessionId }));
  const slot = spec.slot ?? '';
  const environment = sessionEnvironment({
    slot,
    anthropicBaseUrl: dependencies.proxy.baseUrl('anthropic'),
    openaiBaseUrl: dependencies.proxy.baseUrl('openai'),
    sessionToken: token,
    registryProxyUrl: dependencies.registryProxyUrl,
    goModCache: dependencies.goModCache,
    projectCache:
      dependencies.projectCaches === undefined || spec.project === undefined
        ? undefined
        : join(dependencies.projectCaches, spec.project),
  });
  const searchPath =
    slot === '' ? dependencies.searchPath : `${toolchainFolder(slot)}:${dependencies.searchPath}`;
  const readOnly = readOnlyPaths(slot, slot === '' ? [] : (spec.protected ?? []));
  if (!readOnly.ok) return readOnly;
  const unit = sessionUnit(
    {
      sessionId: spec.sessionId,
      slot,
      ...(readOnly.value.length === 0 ? {} : { readOnly: readOnly.value }),
      sessionRoot: dependencies.sessionRoot,
      access: spec.access,
      limits: dependencies.limits,
      environment: { ...dependencies.variables(spec.runId), ...environment, PATH: searchPath },
      command,
    },
    properties,
  );
  if (!unit.ok) return unit;
  const { path, text } = unit.value.environmentFile;
  const written = dependencies.effects.write(path, text);
  return written.ok
    ? unit
    : err(problem(errors, 'error_session_environment_unwritable', { path, reason: written.error }));
}

/**
 * Starts one piped session process in its unit; its kill also stops the whole unit through the launcher.
 * @param dependencies The effects.
 * @param properties The unit properties this host enforces.
 * @param spec The session.
 * @param command The command.
 * @returns The pipe, or why it cannot run.
 */
function pipeOf(
  dependencies: HostDependencies,
  properties: ReadonlySet<UnitProperty>,
  spec: SessionSpec,
  command: readonly string[],
): Result<SessionPipe, Problem> {
  const unit = preparedUnit(dependencies, properties, spec, command);
  if (!unit.ok) return unit;
  const piped = dependencies.effects.pipe(unit.value.argv, { PATH: dependencies.searchPath });
  if (!piped.ok) return piped;
  return ok({
    ...piped.value,
    kill: async () => {
      await piped.value.kill();
      await stopUnit(dependencies.effects.run, unit.value.name);
    },
  });
}

/**
 * Builds what edgard gives one runtime: session processes and pipes in their units, the guard hook through the edgar CLI, version probes, and the proxy's base URLs, which hold no token.
 * @param dependencies The proxy, host facts, session root, limits, CLI and effects.
 * @param runtime The runtime, named in its failures.
 * @returns The host.
 */
export function runtimeHost(dependencies: HostDependencies, runtime: RuntimeName): RuntimeHost {
  const properties = enforceable(dependencies.facts);
  const { effects } = dependencies;
  const commandEnvironment = { PATH: dependencies.searchPath };
  return {
    processes: (spec) =>
      unitProcesses({
        runtime,
        name: `${unitPrefix}${spec.sessionId}`,
        unitOf: (command) => preparedUnit(dependencies, properties, spec, command),
        spawn: (unit) => effects.spawn(runtime, unit.argv, commandEnvironment),
        run: effects.run,
      }),
    spawn: (spec, command) => pipeOf(dependencies, properties, spec, command),
    guardCommand: (socket) => [...dependencies.cli, 'guard', '--socket', socket],
    binaryVersion: async (binary) => {
      const read = await effects.read([binary, '--version'], commandEnvironment);
      return read.ok
        ? read
        : err(problem(errors, 'error_session_version_unreadable', { binary, reason: read.error }));
    },
    proxyBaseUrl: (vendor) => dependencies.proxy.baseUrl(vendor),
  };
}

/**
 * Writes a session environment file as a new file at mode 600, removing any file there first, so a looser mode never survives.
 * @param path The file.
 * @param text The variables.
 * @returns Nothing, or why it could not be written.
 */
function writePrivate(path: string, text: string): Result<void, string> {
  return fromThrowing(() => {
    rmSync(path, { force: true });
    writeFileSync(path, text, { mode: 0o600, flag: 'wx' });
  }, describeThrown);
}

/**
 * Starts the launcher with its stdin and stdout piped, in its own process group.
 * @param argv The launcher argv.
 * @param environment The launcher's environment.
 * @returns The pipe, or `error_session_spawn_failed`.
 */
function pipeProcess(
  argv: readonly string[],
  environment: Readonly<Record<string, string>>,
): Result<SessionPipe, Problem> {
  const spawned = fromThrowing(
    () =>
      Bun.spawn([...argv], {
        env: { ...environment },
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'ignore',
        detached: true,
      }),
    describeThrown,
  );
  if (!spawned.ok)
    return err(
      problem(errors, 'error_session_spawn_failed', {
        binary: argv[0] ?? '',
        reason: spawned.error,
      }),
    );
  const child = spawned.value;
  const stdin = new WritableStream<Uint8Array>({
    write: async (chunk) => {
      await child.stdin.write(chunk);
      await child.stdin.flush();
    },
    close: async () => {
      await child.stdin.end();
    },
  });
  const kill = (): Promise<void> => {
    fromThrowing(
      () => process.kill(-child.pid, 'SIGKILL'),
      () => undefined,
    );
    return Promise.resolve();
  };
  return ok({ stdin, stdout: child.stdout, exited: child.exited, kill });
}

/** How long a launcher call, such as a unit's stop or a slot's removal, may run before it is killed. */
const runMilliseconds = 2 * 60_000;

/** How long a read, such as a tool install, a version read or a Go module fetch, may run before it is killed. */
const readMilliseconds = 10 * 60_000;

/**
 * Runs one host command, such as the launcher's stop, and resolves its exit code; a program that cannot start exits 127, and one killed after two minutes exits 137.
 * @param argv The command.
 * @returns The exit code.
 */
async function runCommand(argv: readonly string[]): Promise<number> {
  const ran = await fromPromise(
    () =>
      Bun.spawn([...argv], {
        env: systemEnvironment,
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
        timeout: runMilliseconds,
        killSignal: 'SIGKILL',
      }).exited,
    () => 127,
  );
  return ran.ok ? ran.value : ran.error;
}

/** The most output a captured command keeps, from its end: far more than the lines a check's failure shows. */
const capturedBytes = 64 * 1024;

/**
 * Runs one host command, such as a check's unit, and keeps the end of its stdout and stderr together, in the order they arrive.
 * @param argv The command.
 * @param input What it reads on stdin, nothing when not given.
 * @returns Its exit code, 127 when it could not start, and the last 64 KiB of its output.
 */
async function captureCommand(
  argv: readonly string[],
  input?: string,
): Promise<{ readonly code: number; readonly output: string }> {
  const ran = await fromPromise(
    async () => {
      const child = Bun.spawn([...argv], {
        env: systemEnvironment,
        stdin: input === undefined ? 'ignore' : new Blob([input]),
        stdout: 'pipe',
        stderr: 'pipe',
      });
      let kept = Buffer.alloc(0);
      const keep = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
        for await (const chunk of stream) {
          kept = Buffer.concat([kept, chunk]);
          if (kept.length > capturedBytes) kept = kept.subarray(kept.length - capturedBytes);
        }
      };
      await Promise.all([keep(child.stdout), keep(child.stderr)]);
      return { code: await child.exited, output: kept.toString('utf8') };
    },
    () => ({ code: 127, output: '' }),
  );
  return ran.ok ? ran.value : ran.error;
}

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
 * @returns The output of a command that exits 0, or why it did not.
 */
async function readCommand(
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
    return { output, stderr: stderr.trim().slice(-2000), code, killed: child.killed };
  }, describeThrown);
  if (!ran.ok) return ran;
  if (ran.value.code === 0 && !ran.value.killed) return ok(ran.value.output);
  return err(readFailure(ran.value));
}

/** The real host effects: a private file write, the launcher spawned plain or piped, and host commands run or read. */
export const hostEffects: HostEffects = {
  write: writePrivate,
  spawn: spawnProcess,
  pipe: pipeProcess,
  run: runCommand,
  capture: captureCommand,
  read: readCommand,
};

/**
 * Removes a run's slot through the session launcher, which can delete what the run's agent users wrote there; every slot service of a worker with sessions removes slots this way.
 * @param runId The run the slot belongs to.
 * @returns Once the slot is gone; rejects when the launcher could not remove it.
 */
export function releaseSlot(runId: RunId): Promise<void> {
  return removeSlot(hostEffects.run, runId);
}
