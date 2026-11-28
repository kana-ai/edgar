import { WorkspaceFile } from '@edgar/configuration';
import { describe, expect, test } from 'bun:test';
import { quotaCpus, readCpuMax, resolveProcesses, workerSettings } from '../../src/process/workers';

describe('quotaCpus', () => {
  test.each([
    ['800000 100000', 8],
    ['150000 100000', 1],
    ['250000 100000\n', 2],
    ['50000 100000', 1],
  ])('reads %p as %i CPUs', (text, cpus) => {
    expect(quotaCpus(text)).toBe(cpus);
  });

  test.each([['max 100000'], ['800000 0'], [''], ['eight cpus'], ['800000']])(
    'finds no quota in %p',
    (text) => {
      expect(quotaCpus(text)).toBeUndefined();
    },
  );
});

describe('resolveProcesses', () => {
  const cpus = (): number => 24;

  test('keeps a fixed count', () => {
    expect(resolveProcesses(3, () => ['200000 100000'], cpus)).toBe(3);
  });

  test('takes the tightest quota above the process', () => {
    expect(
      resolveProcesses('auto', () => ['max 100000', '800000 100000', '1600000 100000'], cpus),
    ).toBe(8);
  });

  test.each([
    ['no quota anywhere', ['max 100000']],
    ['no cgroup files', []],
  ])('falls back to the CPUs the runtime may use with %s', (_case, texts) => {
    expect(resolveProcesses('auto', () => texts, cpus)).toBe(24);
  });

  test('never resolves to fewer than one process', () => {
    expect(
      resolveProcesses(
        'auto',
        () => [],
        () => 0,
      ),
    ).toBe(1);
  });
});

describe('readCpuMax', () => {
  test('reads cpu.max from the service cgroup up through its slice to the root, nearest first', () => {
    const files: Readonly<Record<string, string>> = {
      '/proc/self/cgroup': '0::/edgar.slice/edgar-worker@1.service\n',
      '/sys/fs/cgroup/edgar.slice/edgar-worker@1.service/cpu.max': 'max 100000\n',
      '/sys/fs/cgroup/edgar.slice/cpu.max': '800000 100000\n',
    };
    const seen: string[] = [];
    const read = (path: string): string | undefined => {
      seen.push(path);
      return files[path];
    };
    expect(readCpuMax(read)).toEqual(['max 100000\n', '800000 100000\n']);
    expect(seen.at(-1)).toBe('/sys/fs/cgroup/cpu.max');
  });

  test('reads only the root file inside a container namespace or with no cgroup file', () => {
    const files: Readonly<Record<string, string>> = { '/sys/fs/cgroup/cpu.max': '400000 100000' };
    expect(readCpuMax((path) => files[path])).toEqual(['400000 100000']);
  });
});

describe('workerSettings', () => {
  test('reads [workers] from a loaded workspace', () => {
    const file = WorkspaceFile.parse({
      workspace: { name: 'team' },
      workers: { processes: 2, slots: 3 },
    });
    expect(workerSettings({ root: '/w', file, projects: [] })).toEqual({ processes: 2, slots: 3 });
  });

  test('defaults to one process per CPU with one slot when the workspace did not load', () => {
    expect(workerSettings(undefined)).toEqual({ processes: 'auto', slots: 1 });
  });
});
