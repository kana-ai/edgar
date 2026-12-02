import { describe, expect, test } from 'bun:test';
import {
  cgroupControllers,
  enforceable,
  systemdVersion,
  workerUnitOf,
} from '../../src/sandbox/host';
import { networkProperties, unitProperties } from '../../src/sandbox/unit';

const modern = {
  systemd: 255,
  controllers: cgroupControllers('cpuset cpu io memory pids\n'),
  agentUser: true,
  workerUnit: 'edgar-work.service',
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

  test('reads the systemd unit edgard runs in from its cgroup, and only an EDGAR service of the system manager', () => {
    expect([
      workerUnitOf('0::/edgar2.slice/edgar2-worker@3.service\n'),
      workerUnitOf('0::/system.slice/edgar-work.service\n'),
      workerUnitOf('0::/user.slice/user-1000.slice/session-4.scope\n'),
      workerUnitOf('0::/system.slice/other.service\n'),
      workerUnitOf('0::/system.slice/edgar-work.service/extra\n'),
      workerUnitOf('0::/system.slice/edgar work.service\n'),
      workerUnitOf('12:pids:/system.slice/edgar-work.service\n'),
      workerUnitOf(null),
      workerUnitOf('0::/system.slice/system-edgar2\\x2dworker.slice/edgar2-worker@1.service\n'),
      workerUnitOf('0::/edgar.slice/edgar-workers.slice/edgar-work.service\n'),
      workerUnitOf('0::/user.slice/user-1000.slice/user@1000.service/app.slice/edgar-x.service\n'),
      workerUnitOf('0::/other.slice/edgar-work.service\n'),
      workerUnitOf('0::/edgar-work.service\n'),
    ]).toEqual([
      'edgar2-worker@3.service',
      'edgar-work.service',
      null,
      null,
      null,
      null,
      null,
      null,
      'edgar2-worker@1.service',
      'edgar-work.service',
      null,
      null,
      null,
    ]);
  });

  test('a modern systemd host with cgroup v2 and the agent uid enforces every property', () => {
    expect([...enforceable(modern)].toSorted()).toEqual(
      [...unitProperties, ...networkProperties].toSorted(),
    );
    expect(
      networkProperties.filter((name) => enforceable({ ...modern, systemd: 237 }).has(name)),
    ).toEqual(['PrivateNetwork']);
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
        'StopPropagatedFrom',
        'ProtectHome',
        'ProtectSystem',
        'ReadOnlyPaths',
        'ReadWritePaths',
        'MemoryMax',
        'ProtectProc',
        'ProcSubset',
      ],
    ],
    [
      'systemd 246',
      { ...modern, systemd: 246 },
      ['ProtectProc', 'ProcSubset', 'StopPropagatedFrom'],
    ],
    ['systemd 248', { ...modern, systemd: 248 }, ['StopPropagatedFrom']],
    ['no worker unit', { ...modern, workerUnit: null }, ['StopPropagatedFrom']],
  ] as const)('%s leaves out what it cannot enforce', (_name, facts, missing) => {
    const offered = enforceable(facts);
    expect(unitProperties.filter((name) => !offered.has(name)).toSorted()).toEqual(
      [...missing].toSorted(),
    );
  });
});
