import { fromPromise } from '@edgar/core';
import { agentUser, unitProperties, type UnitProperty } from './unit';

interface Requirement {
  readonly since: number;
  readonly controller: string | null;
}

/** What the host offers, read once at start: the systemd version, the cgroup v2 controllers, whether the agent uid exists. */
export interface HostFacts {
  readonly systemd: number | null;
  readonly controllers: ReadonlySet<string>;
  readonly agentUser: boolean;
}

/** The oldest systemd version that enforces each property, and the cgroup controller it needs, if any. */
const requirements = {
  User: { since: 1, controller: null },
  ProtectSystem: { since: 232, controller: null },
  ReadWritePaths: { since: 231, controller: null },
  ReadOnlyPaths: { since: 231, controller: null },
  PrivateTmp: { since: 1, controller: null },
  ProtectHome: { since: 232, controller: null },
  NoNewPrivileges: { since: 187, controller: null },
  ProtectProc: { since: 247, controller: null },
  ProcSubset: { since: 247, controller: null },
  IPAddressAllow: { since: 235, controller: 'cgroup2' },
  IPAddressDeny: { since: 235, controller: 'cgroup2' },
  MemoryMax: { since: 231, controller: 'memory' },
  TasksMax: { since: 228, controller: 'pids' },
  RuntimeMaxSec: { since: 229, controller: null },
} as const satisfies Record<UnitProperty, Requirement>;

/**
 * Reads the major version from `systemctl --version`.
 * @param text The command's output.
 * @returns The version, or null when it is not systemd.
 */
export function systemdVersion(text: string): number | null {
  const match = /^systemd (\d+)/.exec(text);
  return match?.[1] === undefined ? null : Number(match[1]);
}

/**
 * Reads the controllers of the unified cgroup hierarchy; any file content at all means cgroup v2.
 * @param text The content of /sys/fs/cgroup/cgroup.controllers, or null when it is missing.
 * @returns The controllers, with `cgroup2` added when the hierarchy is unified.
 */
export function cgroupControllers(text: string | null): ReadonlySet<string> {
  if (text === null) return new Set();
  return new Set(['cgroup2', ...text.split(/\s+/).filter((name) => name !== '')]);
}

/**
 * Lists the unit properties this host enforces; the session unit builder refuses a policy needing any other.
 * @param facts What the host offers.
 * @returns The enforceable properties.
 */
export function enforceable(facts: HostFacts): ReadonlySet<UnitProperty> {
  const version = facts.systemd ?? 0;
  return new Set(
    unitProperties.filter((name) => {
      const requirement: Requirement = requirements[name];
      const controller =
        requirement.controller === null || facts.controllers.has(requirement.controller);
      return version >= requirement.since && controller && (name !== 'User' || facts.agentUser);
    }),
  );
}

/**
 * Runs one read-only host command.
 * @param command The command and its arguments.
 * @returns Its output and whether it exited 0; a missing program is a failure.
 */
async function probe(
  command: readonly string[],
): Promise<{ readonly output: string; readonly ok: boolean }> {
  const ran = await fromPromise(
    async () => {
      const child = Bun.spawn([...command], {
        stdout: 'pipe',
        stderr: 'ignore',
        stdin: 'ignore',
        env: { PATH: '/usr/bin:/bin', LANG: 'C' },
      });
      const output = await new Response(child.stdout).text();
      return { output, ok: (await child.exited) === 0 };
    },
    () => ({ output: '', ok: false }),
  );
  return ran.ok ? ran.value : ran.error;
}

/**
 * Reads the host facts: `systemctl --version`, the cgroup v2 controllers and whether the agent uid exists.
 * @returns The facts; anything unreadable counts as missing, so the policy is refused, never weakened.
 */
export async function readHostFacts(): Promise<HostFacts> {
  const [systemctl, user, controllers] = await Promise.all([
    probe(['systemctl', '--version']),
    probe(['id', '-u', agentUser]),
    fromPromise(
      () => Bun.file('/sys/fs/cgroup/cgroup.controllers').text(),
      () => null,
    ),
  ]);
  return {
    systemd: systemctl.ok ? systemdVersion(systemctl.output) : null,
    controllers: cgroupControllers(controllers.ok ? controllers.value : null),
    agentUser: user.ok,
  };
}
