import { describe, expect, test } from 'bun:test';
import { runId } from '@edgar/core';
import { parseConfiguration, releaseCli, runPage } from '../src/configuration';

describe('parseConfiguration', () => {
  test('fills the defaults', () => {
    expect(parseConfiguration({})).toMatchObject({
      ok: true,
      value: { hostname: '127.0.0.1', port: undefined, release: 'development' },
    });
  });

  test("takes the web console's address without its trailing slash, and refuses plain http off loopback", () => {
    expect(parseConfiguration({ EDGAR_WEB_URL: 'https://edgar.example.com/' })).toMatchObject({
      ok: true,
      value: { web: 'https://edgar.example.com' },
    });
    expect(parseConfiguration({})).toMatchObject({ ok: true, value: { web: undefined } });
    expect(parseConfiguration({ EDGAR_WEB_URL: 'http://edgar.example.com' })).toMatchObject({
      ok: false,
      error: [{ code: 'error_configuration_invalid' }],
    });
  });

  test('takes the public address without its trailing slash, and refuses plain http off loopback', () => {
    expect(parseConfiguration({ EDGAR_PUBLIC_URL: 'https://edgar.example.com/' })).toMatchObject({
      ok: true,
      value: { publicAddress: 'https://edgar.example.com' },
    });
    expect(parseConfiguration({})).toMatchObject({ ok: true, value: { publicAddress: undefined } });
    expect(parseConfiguration({ EDGAR_PUBLIC_URL: 'http://edgar.example.com' })).toMatchObject({
      ok: false,
      error: [{ code: 'error_configuration_invalid' }],
    });
  });

  test('takes the workspace time zone, UTC when unset, and refuses one that is not an IANA zone', () => {
    expect(parseConfiguration({ EDGAR_TIME_ZONE: 'Europe/Berlin' })).toMatchObject({
      ok: true,
      value: { timeZone: 'Europe/Berlin' },
    });
    expect(parseConfiguration({})).toMatchObject({ ok: true, value: { timeZone: 'UTC' } });
    expect(parseConfiguration({ EDGAR_TIME_ZONE: 'Mars/Olympus' })).toMatchObject({
      ok: false,
      error: [{ code: 'error_configuration_invalid' }],
    });
  });

  test('refuses a port that is not a port and a host that is not an address', () => {
    expect(parseConfiguration({ EDGAR_PORT: '99999', EDGAR_HOST: 'not a host' })).toMatchObject({
      ok: false,
      error: [{ code: 'error_configuration_invalid' }, { code: 'error_configuration_invalid' }],
    });
  });

  test('takes an absolute socket path and refuses a relative one', () => {
    const socket = '/srv/edgar/run/edgard.sock';
    expect(parseConfiguration({ EDGAR_SOCKET: socket })).toMatchObject({
      ok: true,
      value: { socket },
    });
    expect(parseConfiguration({ EDGAR_SOCKET: 'run/edgard.sock' })).toMatchObject({
      ok: false,
      error: [{ code: 'error_configuration_invalid' }],
    });
  });

  test('takes the session folders together, with the guard command, or none of them', () => {
    const folders = {
      EDGAR_SESSION_ROOT: '/srv/e/sessions',
      EDGAR_SLOTS_ROOT: '/srv/e/slots',
      EDGAR_MIRRORS_ROOT: '/srv/e/mirrors',
      EDGAR_RUNS_ROOT: '/srv/e/runs',
      EDGAR_GUARD_ROOT: '/srv/e/guard',
      EDGAR_CLI: '/srv/e/bun /srv/e/current/apps/cli/src/main.ts',
    };
    expect(parseConfiguration(folders, undefined)).toMatchObject({
      ok: true,
      value: {
        sessions: {
          sessionRoot: '/srv/e/sessions',
          slotsRoot: '/srv/e/slots',
          mirrorsRoot: '/srv/e/mirrors',
          runsRoot: '/srv/e/runs',
          guardRoot: '/srv/e/guard',
          cli: ['/srv/e/bun', '/srv/e/current/apps/cli/src/main.ts'],
          proxyPort: 0,
          registryTunnelPort: 0,
          searchPath: '/usr/local/bin:/usr/bin:/bin',
        },
      },
    });
    expect(parseConfiguration({})).toMatchObject({ ok: true, value: { sessions: undefined } });
    const { EDGAR_GUARD_ROOT: _guard, ...partial } = folders;
    expect(parseConfiguration(partial, undefined)).toMatchObject({
      ok: false,
      error: [{ code: 'error_configuration_invalid' }],
    });
    expect(
      parseConfiguration({ ...folders, EDGAR_SESSION_PATH: '/opt/runtimes/bin:/usr/bin' }),
    ).toMatchObject({
      ok: true,
      value: { sessions: { searchPath: '/opt/runtimes/bin:/usr/bin' } },
    });
    expect(
      parseConfiguration({
        ...folders,
        EDGAR_PROXY_PORT: '4201',
        EDGAR_REGISTRY_TUNNEL_PORT: '4301',
      }),
    ).toMatchObject({
      ok: true,
      value: { sessions: { proxyPort: 4201, registryTunnelPort: 4301 } },
    });
    expect(parseConfiguration({ ...folders, EDGAR_REGISTRY_TUNNEL_PORT: '70000' })).toMatchObject({
      ok: false,
      error: [{ code: 'error_configuration_invalid' }],
    });
    expect(parseConfiguration({ ...folders, EDGAR_SESSION_PATH: 'bin:/usr/bin' })).toMatchObject({
      ok: false,
      error: [{ code: 'error_configuration_invalid' }],
    });
    expect(parseConfiguration({ ...folders, EDGAR_CLI: 'bun main.ts' })).toMatchObject({
      ok: false,
      error: [{ code: 'error_configuration_invalid' }],
    });
  });

  test('takes the invocation id of the worker the watchdog last killed, which the unit writes', () => {
    const killed = '592f0770dca1469f9bc25faa40fe5430';
    expect(parseConfiguration({ EDGAR_WATCHDOG_KILLED: killed })).toMatchObject({
      ok: true,
      value: { watchdogKilled: killed },
    });
    expect(parseConfiguration({})).toMatchObject({
      ok: true,
      value: { watchdogKilled: undefined },
    });
    expect(parseConfiguration({ EDGAR_WATCHDOG_KILLED: 'watchdog' })).toMatchObject({
      ok: false,
      error: [{ code: 'error_configuration_invalid' }],
    });
  });

  test('takes the toolchain cache when it is set', () => {
    const folders = {
      EDGAR_SESSION_ROOT: '/srv/e/sessions',
      EDGAR_SLOTS_ROOT: '/srv/e/slots',
      EDGAR_MIRRORS_ROOT: '/srv/e/mirrors',
      EDGAR_RUNS_ROOT: '/srv/e/runs',
      EDGAR_GUARD_ROOT: '/srv/e/guard',
      EDGAR_CLI: '/srv/e/bun',
    };
    expect(parseConfiguration({ ...folders, EDGAR_CACHE_ROOT: '/srv/e/cache' })).toMatchObject({
      ok: true,
      value: { sessions: { toolchains: { cacheRoot: '/srv/e/cache' } } },
    });
    const without = parseConfiguration(folders);
    expect(without.ok && without.value.sessions?.toolchains).toBe(undefined);
  });

  test.each([
    ['inside the slots folder', '/srv/e/slots/runs'],
    ['inside the toolchain cache', '/srv/e/cache/runs'],
    ['around the session folder', '/srv/e'],
  ])('refuses a runs folder %s, since the saved review rounds live there', (_name, runs) => {
    const folders = {
      EDGAR_SESSION_ROOT: '/srv/e/sessions',
      EDGAR_SLOTS_ROOT: '/srv/e/slots',
      EDGAR_MIRRORS_ROOT: '/srv/e/mirrors',
      EDGAR_RUNS_ROOT: runs,
      EDGAR_GUARD_ROOT: '/srv/e/guard',
      EDGAR_CLI: '/srv/e/bun',
      EDGAR_CACHE_ROOT: '/srv/e/cache',
    };
    expect(parseConfiguration(folders)).toMatchObject({
      ok: false,
      error: [{ code: 'error_configuration_invalid' }],
    });
  });

  test('defaults the guard command to the edgar binary beside a compiled edgard', () => {
    const { EDGAR_CLI: _cli, ...folders } = {
      EDGAR_SESSION_ROOT: '/srv/e/sessions',
      EDGAR_SLOTS_ROOT: '/srv/e/slots',
      EDGAR_MIRRORS_ROOT: '/srv/e/mirrors',
      EDGAR_RUNS_ROOT: '/srv/e/runs',
      EDGAR_GUARD_ROOT: '/srv/e/guard',
      EDGAR_CLI: '/srv/e/bun main.ts',
    };
    const built = releaseCli('file:///$bunfs/root/edgard', '/srv/e/current/bin/edgard');
    expect(built).toBe('/srv/e/current/bin/edgar');
    expect(releaseCli('file:///srv/e/apps/edgard/src/configuration.ts', '/usr/bin/bun')).toBe(
      undefined,
    );
    expect(parseConfiguration(folders, built)).toMatchObject({
      ok: true,
      value: { sessions: { cli: ['/srv/e/current/bin/edgar'] } },
    });
    expect(parseConfiguration({ ...folders, EDGAR_CLI: '/opt/edgar' }, built)).toMatchObject({
      ok: true,
      value: { sessions: { cli: ['/opt/edgar'] } },
    });
    const partial = parseConfiguration(folders, undefined);
    expect(partial.ok ? [] : partial.error.map((entry) => entry.message)).toEqual([
      'EDGAR_CLI: set every session variable, or none of them',
    ]);
    expect(parseConfiguration({}, built)).toMatchObject({
      ok: true,
      value: { sessions: undefined },
    });
  });
});

describe('runPage', () => {
  const run = runId.parse('00000000-0000-4000-8000-000000000412');

  test("links a run under the web console's address, and to nothing without one", () => {
    expect(runPage('https://edgar.example.com/console', run)).toBe(
      'https://edgar.example.com/console/runs/00000000-0000-4000-8000-000000000412',
    );
    expect(runPage(undefined, run)).toBeUndefined();
  });
});
