import {
  describeThrown,
  fromPromise,
  problem,
  type Environment,
  type ExtensionMount,
  type Problem,
  type Result,
} from '@edgar/core';
import {
  checkVersion,
  defaultSessionPath,
  launcher,
  readCommand,
  redactor,
  runtimeOf,
  sessionSettings,
  stackHelper,
  stackSettings,
  type RuntimeAdapter,
} from '@edgar/runtime';
import { constants } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { errors } from '../error';
import { failures, pass, skip, type Check } from '../report/check';

/** What the host probes run: a command with a PATH, whether a file is executable, and a file's text; tests pass fakes. */
export interface HostProbes {
  readonly read: (
    argv: readonly string[],
    environment: Readonly<Record<string, string>>,
  ) => Promise<Result<string, string>>;
  readonly executable: (path: string) => Promise<Result<void, string>>;
  readonly text: (path: string) => Promise<Result<string, string>>;
}

/** The real probes: the host's command reader and an execute-permission check. */
const hostProbes: HostProbes = {
  read: readCommand,
  executable: (path) => fromPromise(() => access(path, constants.X_OK), describeThrown),
  text: (path) => fromPromise(() => readFile(path, 'utf8'), describeThrown),
};

/** The most characters of a command's output a check shows, from its end. */
const evidenceLength = 500;

const redact = redactor([]);

/**
 * Makes a command's output safe and short for a report: every key-shaped value is redacted, then only its end is kept.
 * @param text The output.
 * @returns The redacted end of it.
 */
function evidence(text: string): string {
  const redacted = redact(text);
  const safe = typeof redacted === 'string' ? redacted : '';
  return safe.length > evidenceLength ? `...${safe.slice(-evidenceLength)}` : safe;
}

/**
 * Checks that the session launcher exists and is executable.
 * @param probes The probes.
 * @returns The check.
 */
async function checkLauncher(probes: HostProbes): Promise<readonly Check[]> {
  const found = await probes.executable(launcher);
  if (found.ok) return [pass('session launcher', launcher)];
  const reason = evidence(found.error);
  return failures('session launcher', [
    problem(errors, 'error_session_launcher_missing', { path: launcher, reason }),
  ]);
}

/**
 * Checks what a project's `[stack]` needs on this host: the stack helper can be run, and the settings file can be read and names every setting the helper refuses to run without.
 * @param probes The probes.
 * @returns The check.
 */
async function checkStack(probes: HostProbes): Promise<readonly Check[]> {
  const found = await probes.executable(stackHelper);
  if (!found.ok) {
    const reason = evidence(found.error);
    const missing = problem(errors, 'error_stack_helper_missing', { path: stackHelper, reason });
    return failures('dev stack helper', [missing]);
  }
  const read = await probes.text(sessionSettings);
  if (!read.ok) {
    const reason = evidence(read.error);
    const unread = problem(errors, 'error_stack_settings_unreadable', {
      path: sessionSettings,
      reason,
    });
    return failures('dev stack helper', [unread]);
  }
  const lines = read.value.split('\n');
  const unset = stackSettings.filter(
    (key) => !lines.some((line) => line.startsWith(`${key}=`) && line.length > key.length + 1),
  );
  if (unset.length === 0) return [pass('dev stack helper', stackHelper)];
  const keys = unset.join(', ');
  return failures('dev stack helper', [
    problem(errors, 'error_stack_settings_missing', { path: sessionSettings, keys }),
  ]);
}

/**
 * Builds the failing check of a mount's runtime program.
 * @param mount The mount that provides the runtime.
 * @param found What went wrong.
 * @returns The failing check, tagged with the mount.
 */
function binaryFailure(mount: string, found: Problem): readonly Check[] {
  return failures('runtime binary', [found]).map((check) => ({ ...check, mount }));
}

/**
 * Runs a runtime's program with `--version` on the session PATH, and compares the version with the oldest one the runtime supports, when it states one.
 * @param mount The mount that provides the runtime.
 * @param adapter The runtime.
 * @param binary The runtime's program.
 * @param path The session PATH.
 * @param probes The probes.
 * @returns The check: the version, or the command and the end of its stderr, or the version found and the minimum.
 */
async function checkBinary(
  mount: string,
  adapter: RuntimeAdapter,
  binary: string,
  path: string,
  probes: HostProbes,
): Promise<readonly Check[]> {
  const read = await probes.read([binary, '--version'], { PATH: path });
  if (!read.ok) {
    const details = { command: `${binary} --version`, path, binary, reason: evidence(read.error) };
    return binaryFailure(mount, problem(errors, 'error_runtime_binary_unrunnable', details));
  }
  const minimum = adapter.minimumVersion;
  if (minimum !== undefined) {
    const supported = checkVersion(adapter.name, binary, read.value, minimum);
    if (!supported.ok) {
      const found = evidence(supported.error.vendorCode ?? '');
      const details = { binary, path, found, runtime: adapter.name, minimum };
      return binaryFailure(mount, problem(errors, 'error_runtime_version_too_old', details));
    }
  }
  const version = evidence(read.value.trim().split('\n')[0] ?? '');
  return [{ ...pass('runtime binary', `${binary}: ${version}`), mount }];
}

/**
 * Probes what agent sessions need on this host at run time: the session launcher, the program of each mounted runtime on the session PATH, and the dev stack helper when a project runs a dev stack. A host runs agent sessions when EDGAR_SESSION_ROOT is set.
 * @param mounts The mounted extensions, unknown when the configuration did not load.
 * @param environment The workspace's variables.
 * @param stacked Whether a project runs a dev stack for its runs.
 * @param probes Runs the commands and reads the files.
 * @returns One check for the launcher, one per runtime program and one for the stack helper, or one skip.
 */
export async function checkHost(
  mounts: readonly Pick<ExtensionMount, 'mountId' | 'runtime'>[] | undefined,
  environment: Environment,
  stacked: boolean,
  probes: HostProbes = hostProbes,
): Promise<readonly Check[]> {
  if (environment['EDGAR_SESSION_ROOT'] === undefined)
    return [skip('agent sessions', 'EDGAR_SESSION_ROOT is not set, so this host runs none')];
  const checks = [...(await checkLauncher(probes)), ...(stacked ? await checkStack(probes) : [])];
  if (mounts === undefined)
    return [...checks, skip('runtime binary', 'the extensions did not load')];
  const path = environment['EDGAR_SESSION_PATH'] ?? defaultSessionPath;
  for (const mount of mounts) {
    const adapter = runtimeOf(mount.runtime);
    if (adapter.ok && adapter.value.binary !== undefined)
      checks.push(
        ...(await checkBinary(mount.mountId, adapter.value, adapter.value.binary, path, probes)),
      );
  }
  return checks;
}
