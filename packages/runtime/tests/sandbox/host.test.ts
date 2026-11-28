import { describe, expect, test } from 'bun:test';
import { cgroupControllers, enforceable, systemdVersion } from '../../src/sandbox/host';
import { unitProperties } from '../../src/sandbox/unit';

const modern = {
  systemd: 255,
  controllers: cgroupControllers('cpuset cpu io memory pids\n'),
  agentUser: true,
};

describe('host enforcement', () => {
  test('reads the systemd version and the cgroup v2 controllers', () => {
    expect([
      systemdVersion('systemd 255 (255.4-1ubuntu8)\n+PAM +AUDIT'),
      systemdVersion('zsh: command not found'),
    ]).toEqual([255, null]);
    expect([...cgroupControllers('memory pids\n')]).toEqual(['cgroup2', 'memory', 'pids']);
    expect([...cgroupControllers(null)]).toEqual([]);
  });

  test('a modern systemd host with cgroup v2 and the agent uid enforces every property', () => {
    expect([...enforceable(modern)].toSorted()).toEqual([...unitProperties].toSorted());
  });

  test.each([
    ['no systemd', { ...modern, systemd: null }, unitProperties],
    [
      'cgroup v1',
      { ...modern, controllers: cgroupControllers(null) },
      ['IPAddressAllow', 'IPAddressDeny', 'MemoryMax', 'TasksMax'],
    ],
    ['no agent uid', { ...modern, agentUser: false }, ['User']],
    [
      'systemd 230',
      { ...modern, systemd: 230 },
      [
        'IPAddressAllow',
        'IPAddressDeny',
        'ProtectHome',
        'ProtectSystem',
        'ReadOnlyPaths',
        'ReadWritePaths',
        'MemoryMax',
        'ProtectProc',
        'ProcSubset',
      ],
    ],
    ['systemd 246', { ...modern, systemd: 246 }, ['ProtectProc', 'ProcSubset']],
  ] as const)('%s leaves out what it cannot enforce', (_name, facts, missing) => {
    const offered = enforceable(facts);
    expect(unitProperties.filter((name) => !offered.has(name)).toSorted()).toEqual(
      [...missing].toSorted(),
    );
  });
});
