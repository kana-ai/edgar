import {
  err,
  fromThrowing,
  ok,
  problem,
  protectedPaths,
  type Problem,
  type Result,
  type SessionId,
} from '@edgar/core';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { errors } from '../error';
import type { SlotAccess } from '../port/types';

/** The first user of the agent pool; the launcher runs each session as a free pool user, so sessions never share a uid, and none can read edgard's shared secrets. */
export const agentUser = 'edgar-agent-1';

/** The slice every session unit runs in. */
export const sessionSlice = 'edgar-sessions.slice';

/** The unit name prefix the host launcher gives every session unit. */
export const unitPrefix = 'edgar-session-';

/** Every unit property the host launcher sets on a session unit; a host that cannot enforce one is refused. */
export const unitProperties = [
  'User',
  'ProtectSystem',
  'ReadWritePaths',
  'ReadOnlyPaths',
  'PrivateTmp',
  'ProtectHome',
  'NoNewPrivileges',
  'ProtectProc',
  'ProcSubset',
  'IPAddressAllow',
  'IPAddressDeny',
  'StopPropagatedFrom',
  'MemoryMax',
  'TasksMax',
  'RuntimeMaxSec',
] as const;

/** The unit properties a session with no network also needs: its own network namespace and an empty /run. */
export const networkProperties = ['PrivateNetwork', 'TemporaryFileSystem'] as const;

/** One unit property. */
export type UnitProperty = (typeof unitProperties)[number] | (typeof networkProperties)[number];

/** The resource limits of one session. */
export interface UnitLimits {
  readonly memoryMaxBytes: number;
  readonly tasksMax: number;
  readonly runtimeMaxSeconds: number;
}

/** What a sandbox adapter promises about a checkout's history: `protectsCheckoutHistory` holds when sessions and checks can neither write the checkout's git metadata nor run git that changes it, so a ref edgard keeps in the checkout is its own. A sandbox that does not state it promises nothing, and the card workflow then sends one commit and gives a retry a fresh checkout. */
export interface SandboxContract {
  readonly protectsCheckoutHistory: boolean;
}

/** The contract of the session unit sandbox: the launcher mounts a checkout's `.git` read-only in every session and check that writes the checkout (`ReadOnlyPaths=$git` beside `ReadWritePaths=$slot`), and the whole checkout read-only in every other, so only edgard changes its history. */
export const unitSandbox: SandboxContract = { protectsCheckoutHistory: true };

/** The root-owned launcher that builds a session unit; edgard reaches it through sudo and passes checked values, never unit properties. */
export const launcher = '/usr/local/sbin/edgar-session-run';

/** The root-owned helper that runs a run's dev stack with docker compose; edgard reaches it through sudo and names only a verb, a project, a slot and a run, never a path or a flag. */
export const stackHelper = '/usr/local/sbin/edgar-stack-run';

/** The settings file the session launcher and the stack helper read, which the host's setup writes. */
export const sessionSettings = '/etc/edgar-sessions.conf';

/** The settings the stack helper refuses every verb without. */
export const stackSettings = ['STACK_USER', 'STACK_POOL_SIZE', 'WORKSPACE_ROOT'] as const;

/** The PATH agent sessions see when EDGAR_SESSION_PATH is unset. */
export const defaultSessionPath = '/usr/local/bin:/usr/bin:/bin';

/** A plain absolute path: no spaces, quotes or characters a unit property would read specially. */
const plainPath = /^\/[A-Za-z0-9._/-]+$/;

/** What a session unit runs and where; `sessionRoot` is the launcher's SESSION_ROOT, where the environment file goes; `cache`, a project's folder under the launcher's CACHE_ROOT, is the one extra folder a setup step may write; `readOnly` are paths in the slot the unit may not write, such as a project's protected files; `network` set to `none` gives the unit only a loopback of its own, where it reaches nothing of the host. */
export interface UnitSpec {
  readonly sessionId: SessionId;
  readonly slot: string;
  readonly cache?: string;
  readonly readOnly?: readonly string[];
  readonly network?: 'none';
  readonly sessionRoot: string;
  readonly access: SlotAccess;
  readonly limits: UnitLimits;
  readonly environment: Readonly<Record<string, string>>;
  readonly command: readonly string[];
}

/** The environment of a session unit: the text the caller writes at `path` with mode 600 before it spawns the launcher. */
export interface EnvironmentFile {
  readonly path: string;
  readonly text: string;
}

/** A built unit: the launcher argv, which never holds a variable's value, and the environment file it reads. */
export interface SessionUnit {
  readonly name: string;
  readonly argv: readonly string[];
  readonly environmentFile: EnvironmentFile;
}

/**
 * Checks the values that go into unit properties.
 * @param spec The unit spec.
 * @returns The first problem, or undefined.
 */
function invalid(spec: UnitSpec): Problem | undefined {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(spec.sessionId))
    return problem(errors, 'error_sandbox_invalid', {
      reason: 'the session id is not a lowercase uuid',
      field: 'sessionId',
    });
  const limits = Object.entries(spec.limits).find(
    ([, value]) => !Number.isSafeInteger(value) || value <= 0,
  );
  if (limits !== undefined)
    return problem(errors, 'error_sandbox_invalid', {
      reason: 'a limit is not a positive whole number',
      field: limits[0],
    });
  const path = (['slot', 'sessionRoot', 'cache'] as const).find((field) => {
    const value = spec[field];
    return value !== undefined && !plainPath.test(value);
  });
  if (path !== undefined)
    return problem(errors, 'error_sandbox_invalid', {
      reason: `the ${path} is not a plain absolute path`,
      field: path,
    });
  if (spec.command.length === 0)
    return problem(errors, 'error_sandbox_invalid', {
      reason: 'there is no command',
      field: 'command',
    });
  const name = Object.keys(spec.environment).find((key) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key));
  if (name !== undefined)
    return problem(errors, 'error_sandbox_invalid', {
      reason: `${name} is not a variable name`,
      field: 'environment',
    });
  const broken = Object.entries(spec.environment).find(([, value]) => /[\r\0]/.test(value));
  if (broken !== undefined)
    return problem(errors, 'error_sandbox_invalid', {
      reason: `the value of ${broken[0]} holds a carriage return or a NUL`,
      field: 'environment',
    });
  return undefined;
}

/**
 * Checks the read-only paths of a spec: each a plain absolute path inside its slot.
 * @param spec The unit spec.
 * @returns The problem, or undefined.
 */
function strayReadOnly(spec: UnitSpec): Problem | undefined {
  const stray = (spec.readOnly ?? []).some(
    (path) => !plainPath.test(path) || !path.startsWith(`${spec.slot}/`),
  );
  return stray
    ? problem(errors, 'error_sandbox_invalid', {
        reason: 'a read-only path is not a plain absolute path inside the slot',
        field: 'readOnly',
      })
    : undefined;
}

/**
 * Lists the paths in a slot that a project's protected globs match, which its session unit makes read-only, so no program in the session writes them; shortcut: only a path that exists when the unit starts can be made read-only, so a new file a glob matches is caught only by the guard's words and the question before the pull request, as is a symbolic link, a path in .git and a name with a character a unit property cannot hold.
 * @param slot The slot.
 * @param globs The protected globs, relative to the slot.
 * @returns The absolute paths, sorted, none for no globs, or `error_sandbox_invalid` when the slot cannot be read.
 */
export function readOnlyPaths(
  slot: string,
  globs: readonly string[],
): Result<readonly string[], Problem> {
  if (globs.length === 0) return ok([]);
  const found = fromThrowing(
    () => {
      const options = { cwd: slot, dot: true, onlyFiles: false, followSymlinks: false };
      const matched = globs.flatMap((glob) => [...new Bun.Glob(glob).scanSync(options)]);
      return [...new Set(protectedPaths(slot, globs, matched))]
        .map((path) => join(slot, path))
        .filter((path) => plainPath.test(path) && !lstatSync(path).isSymbolicLink())
        .toSorted();
    },
    (thrown) => (thrown instanceof Error ? thrown.message : String(thrown)),
  );
  return found.ok
    ? found
    : err(
        problem(errors, 'error_sandbox_invalid', {
          reason: `the protected paths of the slot cannot be read: ${found.error}`,
          field: 'readOnly',
        }),
      );
}

/**
 * Builds the launcher call of one session's transient unit and its environment file, with the extra writable cache folder when the spec has one, each read-only path and no network when the spec asks for none; each `$` of the command is doubled, since systemd-run expands `${NAME}` in a command line and would blank a shell's `${dir##*-}`, and reads `$$` back as `$`; the argv names no user, as the launcher runs the unit as a free agent pool user that only it chooses and grants the slot, with every other process hidden; a policy the host cannot enforce is refused, never weakened.
 * @param spec What the unit runs and where.
 * @param enforceable The properties this host enforces.
 * @returns The unit name, the sudo argv and the environment file, or why it cannot be built.
 */
export function sessionUnit(
  spec: UnitSpec,
  enforceable: ReadonlySet<UnitProperty>,
): Result<SessionUnit, Problem> {
  const bad = invalid(spec) ?? strayReadOnly(spec);
  if (bad !== undefined) return err(bad);
  const needed =
    spec.network === 'none' ? [...unitProperties, ...networkProperties] : unitProperties;
  const missing = needed.find((property) => !enforceable.has(property));
  if (missing !== undefined)
    return err(problem(errors, 'error_sandbox_unenforceable', { property: missing }));
  const limits = spec.limits;
  const argv = [
    'sudo',
    '-n',
    launcher,
    spec.sessionId,
    spec.access === 'read-write' ? 'rw' : 'ro',
    spec.slot,
    String(limits.memoryMaxBytes),
    String(limits.tasksMax),
    String(limits.runtimeMaxSeconds),
    ...(spec.cache === undefined ? [] : ['--cache', spec.cache]),
    ...(spec.readOnly ?? []).flatMap((path) => ['--read-only', path]),
    ...(spec.network === 'none' ? ['--no-network'] : []),
    '--',
    ...spec.command.map((part) => part.replaceAll('$', () => '$$')),
  ];
  const text = Object.entries(spec.environment)
    .toSorted(([left], [right]) => (left < right ? -1 : 1))
    .map(([variable, value]) => `${variable}="${value.replaceAll(/["\\`$]/g, '\\$&')}"\n`)
    .join('');
  return ok({
    name: `${unitPrefix}${spec.sessionId}`,
    argv,
    environmentFile: { path: join(spec.sessionRoot, `${spec.sessionId}.env`), text },
  });
}
