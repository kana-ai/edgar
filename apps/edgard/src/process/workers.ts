import { WorkspaceFile, type Workspace } from '@edgar/configuration';
import { fromThrowing } from '@edgar/core';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';

/** The `[workers]` settings: how many worker processes, and how many runs each holds at once. */
export type WorkerSettings = WorkspaceFile['workers'];

const cgroupRoot = '/sys/fs/cgroup';

/**
 * Reads a text file.
 * @param path The file.
 * @returns Its text, or undefined when it cannot be read.
 */
function readText(path: string): string | undefined {
  const read = fromThrowing(
    () => readFileSync(path, 'utf8'),
    () => undefined,
  );
  return read.ok ? read.value : undefined;
}

/**
 * Reads cgroup v2 `cpu.max` of this process's cgroup and of each parent up to the root, nearest first, since a quota set on a slice limits every service in it.
 * @param read Reads one file; tests pass fixtures.
 * @returns The texts of the files that exist.
 */
export function readCpuMax(
  read: (path: string) => string | undefined = readText,
): readonly string[] {
  const own = (read('/proc/self/cgroup') ?? '').split('\n').find((line) => line.startsWith('0::'));
  const levels = (own?.slice(3) ?? '/').split('/').filter((level) => level !== '');
  const paths = levels.map(
    (_level, index) => `${cgroupRoot}/${levels.slice(0, levels.length - index).join('/')}/cpu.max`,
  );
  return [...paths, `${cgroupRoot}/cpu.max`].flatMap((path) => {
    const text = read(path);
    return text === undefined ? [] : [text];
  });
}

/**
 * Turns one cgroup v2 `cpu.max` text, "<quota> <period>" in microseconds, into whole CPUs.
 * @param cpuMax The text, such as "800000 100000".
 * @returns The CPUs, at least 1, or undefined for "max" (no quota) or text that does not parse.
 */
export function quotaCpus(cpuMax: string): number | undefined {
  const text = cpuMax.trim();
  if (!/^\d{1,15} \d{1,15}$/.test(text)) return undefined;
  const [quota = 0, period = 0] = text.split(' ').map(Number);
  return period > 0 ? Math.max(1, Math.floor(quota / period)) : undefined;
}

/**
 * Resolves `[workers] processes`: a number is kept; "auto" is the tightest cgroup quota above this process, else the CPUs the runtime may use.
 * @param setting The setting.
 * @param cpuMax Reads the `cpu.max` texts, nearest first.
 * @param parallelism The CPUs the runtime may use.
 * @returns How many worker processes to run, at least 1.
 */
export function resolveProcesses(
  setting: WorkerSettings['processes'],
  cpuMax: () => readonly string[] = readCpuMax,
  parallelism: () => number = availableParallelism,
): number {
  if (setting !== 'auto') return setting;
  const quotas = cpuMax().flatMap((text) => {
    const cpus = quotaCpus(text);
    return cpus === undefined ? [] : [cpus];
  });
  return quotas.length > 0 ? Math.min(...quotas) : Math.max(1, parallelism());
}

/**
 * Reads the `[workers]` settings of a workspace.
 * @param workspace The loaded workspace, or undefined when it did not load.
 * @returns Its settings, or the defaults.
 */
export function workerSettings(workspace: Workspace | undefined): WorkerSettings {
  return workspace?.file.workers ?? WorkspaceFile.shape.workers.parse(undefined);
}
