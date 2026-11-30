import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  diskFloor,
  diskPaths,
  freeGigabytes,
  lowestBelow,
  lowText,
  type DiskLow,
} from '../../src/process/disk';

const free: Readonly<Record<string, number>> = { '/srv/a': 10, '/srv/b': 1.5, '/srv/c': 0.5 };

/**
 * Reads the made-up free space of a folder.
 * @param path The folder.
 * @returns Its free gigabytes, or undefined for a folder it does not know.
 */
function freeOf(path: string): number | undefined {
  return free[path];
}

describe('lowestBelow', () => {
  test.each([
    ['the folder with the least free disk', ['/srv/a', '/srv/b', '/srv/c'], 2, '/srv/c'],
    ['nothing when every folder is above the floor', ['/srv/a'], 2, undefined],
    ['nothing when the floor is off', ['/srv/c'], 0, undefined],
    ['nothing for a folder it cannot read', ['/srv/unknown'], 2, undefined],
  ])('finds %s', (_case, paths, floorGb, path) => {
    expect(lowestBelow(paths, floorGb, freeOf)?.path).toBe(path);
  });
});

describe('diskFloor', () => {
  test('looks at most once a minute, and calls onLow once per low spell', () => {
    const clock = { now: 0 };
    const space = { gb: 1 };
    const lows: DiskLow[] = [];
    const floor = diskFloor({
      paths: ['/srv/slots'],
      floorGb: 2,
      free: () => space.gb,
      now: () => clock.now,
      onLow: (low) => {
        lows.push(low);
      },
    });
    const seen = [floor.room()];
    space.gb = 5;
    clock.now = 30_000;
    seen.push(floor.room());
    clock.now = 60_000;
    seen.push(floor.room());
    space.gb = 1;
    clock.now = 120_000;
    seen.push(floor.room(), floor.room());
    expect(seen).toEqual([false, false, true, false, false]);
    expect(lows).toEqual([
      { path: '/srv/slots', freeGb: 1, floorGb: 2 },
      { path: '/srv/slots', freeGb: 1, floorGb: 2 },
    ]);
    expect(floor.warning()).toBe(lowText({ path: '/srv/slots', freeGb: 1, floorGb: 2 }));
  });

  test('has room and no warning above the floor', () => {
    const floor = diskFloor({
      paths: ['/srv/a'],
      floorGb: 2,
      free: freeOf,
      onLow: () => undefined,
    });
    expect([floor.room(), floor.warning()]).toEqual([true, undefined]);
  });
});

describe('lowText', () => {
  test('names the folder, its free disk and the floor', () => {
    expect(lowText({ path: '/srv/slots', freeGb: 1.25, floorGb: 2 })).toBe(
      '/srv/slots has 1.3 GB free, below the floor of 2 GB, so this worker starts no new run until there is more',
    );
  });
});

describe('diskPaths', () => {
  test('lists the workspace and the session folders once each', () => {
    const sessions = {
      sessionRoot: '/srv/sessions',
      slotsRoot: '/srv/slots',
      mirrorsRoot: '/srv/mirrors',
      runsRoot: '/srv/runs',
      guardRoot: '/srv/guard',
      cli: ['/usr/local/bin/edgar'],
      proxyPort: 0,
      registryTunnelPort: 0,
      searchPath: '/usr/bin',
      toolchains: { cacheRoot: '/srv/slots' },
    };
    expect(diskPaths('/srv/workspace', sessions)).toEqual([
      '/srv/workspace',
      '/srv/slots',
      '/srv/runs',
    ]);
    expect(diskPaths('/srv/workspace', undefined)).toEqual(['/srv/workspace']);
  });
});

describe('freeGigabytes', () => {
  test('reads the free disk of a folder, and nothing for a folder that does not exist', () => {
    const found = freeGigabytes(tmpdir());
    expect(typeof found === 'number' && found > 0).toBe(true);
    expect(freeGigabytes(join(tmpdir(), crypto.randomUUID()))).toBeUndefined();
  });
});
