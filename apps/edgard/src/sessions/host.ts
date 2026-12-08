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
  unitSandbox,
  type HostFacts,
  type ProcessHandle,
  type RunCommand,
  type RuntimeHost,
  type SandboxContract,
  type RuntimeAdapter,
  type SessionPipe,
  type SessionSpec,
  type SessionUnit,
  type UnitLimits,
  type UnitProperty,
  toolchainFolder,
  readCommand,
  stopped,
} from '@edgar/runtime';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunEnvironments, RunVariables } from '../cards/environments';
import { privateGoModules } from '../cards/toolchains';
import { errors } from '../error';
import type { ModelProxy } from './proxy';

/** The PATH of the host commands that need only the system, such as the launcher's stop through sudo. */
const systemEnvironment = { PATH: '/usr/bin:/bin' };

/** The host's outside effects a session needs; edgard passes `hostEffects`, tests fakes. */
export interface HostEffects {
  readonly write: (path: string, text: string) => Result<void, string>;
  readonly share: (path: string, text: string) => Result<void, string>;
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
    input: string | undefined,
    signal: AbortSignal,
  ) => Promise<{ readonly code: number; readonly output: string }>;
  readonly read: (
    argv: readonly string[],
    environment: Readonly<Record<string, string>>,
  ) => Promise<Result<string, string>>;
  /** What the sandbox these effects launch sessions and checks in promises; one that states nothing promises nothing. */
  readonly sandbox?: SandboxContract;
}

/** What a runtime host is built from. */
export interface HostDependencies {
  readonly proxy: Pick<ModelProxy, 'tokenOf' | 'moduleTokenOf' | 'providers' | 'baseUrl'>;
  readonly facts: HostFacts;
  readonly sessionRoot: string;
  readonly searchPath: string;
  readonly registryProxyUrl: string;
  readonly goModCache?: string | undefined;
  /** Whether the model proxy serves the Go module server, which fetches into the Go module cache what a session's go lacks. */
  readonly goModuleServer?: boolean | undefined;
  /** The folder of the project caches, which sessions read their project's folder of. */
  readonly projectCaches?: string | undefined;
  readonly limits: UnitLimits;
  readonly cli: readonly string[];
  readonly effects: HostEffects;
  /** The variables of a run's slot environment that this worker holds, which its sessions get under their own. */
  readonly variables: (run: RunId) => RunVariables;
  /** Acquires again, before a session starts, the slot environment of a run that gave it back while it waited; any other run's session keeps what this worker holds. */
  readonly resume: RunEnvironments['resume'];
}

/** What starts EDGAR's own program in a session from the root folder, as a helper of the host and not of the checkout. */
const outsideCheckout = ['/usr/bin/env', '-C', '/'];

/** What a host needs of the runtime it serves. */
type HostedRuntime = Pick<RuntimeAdapter, 'name' | 'environment'>;

/**
 * Points a session's go at the Go module server under the session's module token, with the slot's private modules, when the proxy serves it and the session has a slot.
 * @param dependencies The proxy and whether it serves the Go module server.
 * @param slot The slot, empty for none.
 * @param token The session's module token.
 * @returns The server's URL and the private modules, or undefined.
 */
function goModulesOf(dependencies: HostDependencies, slot: string, token: string | undefined) {
  if (dependencies.goModuleServer !== true || slot === '' || token === undefined) return undefined;
  const proxyUrl = dependencies.proxy.baseUrl({ base: `/modules/${token}/go` });
  return { proxyUrl, privateModules: privateGoModules(slot) };
}

/**
 * Builds the unit of one session command and writes its environment file, which holds the session token, at mode 600, and in a slot the session home's login profiles at mode 644, as `profilesOf` says, which hold no secret; the project's never_edit paths that exist in the slot as the unit starts are made read-only in it; the variables of the run's slot environment go under the session's own, which they never replace.
 * @param dependencies The proxy, the session root, the limits and the effects.
 * @param runtime The session's runtime.
 * @param properties The unit properties this host enforces.
 * @param spec The session.
 * @param command The command.
 * @returns The unit, ready to spawn, or why it cannot run.
 */
function preparedUnit(
  dependencies: HostDependencies,
  runtime: HostedRuntime,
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
    providers: dependencies.proxy.providers.map((provider) => ({
      variables: provider.variables,
      url: dependencies.proxy.baseUrl(provider),
    })),
    sessionToken: token,
    runtime: runtime.environment,
    registryProxyUrl: dependencies.registryProxyUrl,
    goModCache: dependencies.goModCache,
    goModules: goModulesOf(dependencies, slot, dependencies.proxy.moduleTokenOf(spec.sessionId)),
    projectCache:
      dependencies.projectCaches === undefined || spec.project === undefined
        ? undefined
        : join(dependencies.projectCaches, spec.project),
  });
  const searchPath =
    slot === '' ? dependencies.searchPath : `${toolchainFolder(slot)}:${dependencies.searchPath}`;
  const readOnly = readOnlyPaths(slot, slot === '' ? [] : (spec.neverEdit ?? []));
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
  const written = writtenFiles(dependencies.effects, unit.value.environmentFile, {
    slot,
    searchPath,
  });
  return written.ok ? unit : written;
}

/**
 * Writes a session's environment file, private, and in a slot the session home's login profiles, shared, as `profilesOf` says; the first write that fails stops the rest.
 * @param effects The host effects.
 * @param environmentFile The environment file.
 * @param session The slot, empty for none, and the session's PATH.
 * @returns Nothing, or `error_session_environment_unwritable`.
 */
function writtenFiles(
  effects: Pick<HostEffects, 'write' | 'share'>,
  environmentFile: { readonly path: string; readonly text: string },
  session: { readonly slot: string; readonly searchPath: string },
): Result<void, Problem> {
  const { slot, searchPath } = session;
  const files = [
    { ...environmentFile, put: effects.write },
    ...(slot === ''
      ? []
      : profilesOf(slot, searchPath).map((file) => ({ ...file, put: effects.share }))),
  ];
  for (const { path, text, put } of files) {
    const written = put(path, text);
    if (!written.ok)
      return err(
        problem(errors, 'error_session_environment_unwritable', { path, reason: written.error }),
      );
  }
  return ok(undefined);
}

/**
 * The login profiles of a slot's session home, `.profile` for `sh` and `.bash_profile` for `bash`: each sets PATH back to the session's own, since a login shell, as some runtimes start for every command, reads the system profile first, which replaces PATH, then the one in HOME.
 * @param slot The slot.
 * @param searchPath The session's PATH.
 * @returns Each profile's path and text.
 */
function profilesOf(
  slot: string,
  searchPath: string,
): readonly { readonly path: string; readonly text: string }[] {
  const text = `PATH='${searchPath.replaceAll("'", "'\\''")}'\nexport PATH\n`;
  return ['.profile', '.bash_profile'].map((name) => ({
    path: join(slot, '.git', 'edgar-home', name),
    text,
  }));
}

/**
 * Starts one piped session process in its unit; its kill also stops the whole unit through the launcher.
 * @param dependencies The effects.
 * @param runtime The session's runtime.
 * @param properties The unit properties this host enforces.
 * @param spec The session.
 * @param command The command.
 * @returns The pipe, or why it cannot run.
 */
function pipeOf(
  dependencies: HostDependencies,
  runtime: HostedRuntime,
  properties: ReadonlySet<UnitProperty>,
  spec: SessionSpec,
  command: readonly string[],
): Result<SessionPipe, Problem> {
  const unit = preparedUnit(dependencies, runtime, properties, spec, command);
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
 * Builds what edgard gives one runtime: session processes and pipes in their units, the guard hook and the tool server through the edgar CLI, version probes, and the proxy's base URLs, which hold no token.
 * @param dependencies The proxy, host facts, session root, limits, CLI and effects.
 * @param runtime The runtime, named in its failures, whose fixed variables its sessions get.
 * @returns The host.
 */
export function runtimeHost(dependencies: HostDependencies, runtime: HostedRuntime): RuntimeHost {
  const properties = enforceable(dependencies.facts);
  const { effects } = dependencies;
  const commandEnvironment = { PATH: dependencies.searchPath };
  const cli = [...outsideCheckout, ...dependencies.cli];
  return {
    processes: (spec) =>
      unitProcesses({
        runtime: runtime.name,
        name: `${unitPrefix}${spec.sessionId}`,
        unitOf: (command) => preparedUnit(dependencies, runtime, properties, spec, command),
        spawn: (unit) => effects.spawn(runtime.name, unit.argv, commandEnvironment),
        run: effects.run,
      }),
    spawn: (spec, command) => pipeOf(dependencies, runtime, properties, spec, command),
    guardCommand: (socket) => [...cli, 'guard', '--socket', socket],
    toolsCommand: (socket) => [...cli, 'tools', '--socket', socket],
    binaryVersion: async (binary) => {
      const read = await effects.read([binary, '--version'], commandEnvironment);
      return read.ok
        ? read
        : err(problem(errors, 'error_session_version_unreadable', { binary, reason: read.error }));
    },
    proxyBaseUrl: (provider) => dependencies.proxy.baseUrl(provider),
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
 * Writes a file that holds no secret, such as a login profile, as a new file at mode 644, removing any file there first, so the agent user can read it.
 * @param path The file.
 * @param text The text.
 * @returns Nothing, or why it could not be written.
 */
function writeShared(path: string, text: string): Result<void, string> {
  return fromThrowing(() => {
    rmSync(path, { force: true });
    writeFileSync(path, text, { mode: 0o644, flag: 'wx' });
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
 * Runs one host command, such as a check's unit, and keeps the end of its stdout and stderr together, in the order they arrive; once the signal aborts, the command is killed and its output is read no further, since what it started may still hold its pipes.
 * @param argv The command.
 * @param input What it reads on stdin, nothing when undefined.
 * @param signal Kills the command.
 * @returns Its exit code, 127 when it could not start, and the last 64 KiB of its output.
 */
async function captureCommand(
  argv: readonly string[],
  input: string | undefined,
  signal: AbortSignal,
): Promise<{ readonly code: number; readonly output: string }> {
  const ran = await fromPromise(
    async () => {
      const child = Bun.spawn([...argv], {
        env: systemEnvironment,
        stdin: input === undefined ? 'ignore' : new Blob([input]),
        stdout: 'pipe',
        stderr: 'pipe',
        signal,
        killSignal: 'SIGKILL',
      });
      const stop = stopped(signal);
      let kept = Buffer.alloc(0);
      const keep = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
        const reader = stream.getReader();
        for (;;) {
          const next = await Promise.race([reader.read(), stop]);
          if (next === 'stopped') return reader.cancel();
          if (next.done) return;
          kept = Buffer.concat([kept, next.value]);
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

/** The real host effects: a private file write, the launcher spawned plain or piped, host commands run or read, and the session unit sandbox's contract, since the launcher mounts every checkout's `.git` read-only. */
export const hostEffects: HostEffects = {
  write: writePrivate,
  share: writeShared,
  spawn: spawnProcess,
  pipe: pipeProcess,
  run: runCommand,
  capture: captureCommand,
  read: readCommand,
  sandbox: unitSandbox,
};

/**
 * Removes a run's slot through the session launcher, which can delete what the run's agent users wrote there; every slot service of a worker with sessions removes slots this way.
 * @param runId The run the slot belongs to.
 * @returns Once the slot is gone; rejects when the launcher could not remove it.
 */
export function releaseSlot(runId: RunId): Promise<void> {
  return removeSlot(hostEffects.run, runId);
}
