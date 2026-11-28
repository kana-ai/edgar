import { describe, expect, test } from 'bun:test';
import { parseConfiguration, releaseCli } from '../src/configuration';

describe('parseConfiguration', () => {
  test('fills the defaults', () => {
    expect(parseConfiguration({})).toMatchObject({
      ok: true,
      value: { hostname: '127.0.0.1', port: undefined, release: 'development' },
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
    expect(parseConfiguration({ ...folders, EDGAR_SESSION_PATH: 'bin:/usr/bin' })).toMatchObject({
      ok: false,
      error: [{ code: 'error_configuration_invalid' }],
    });
    expect(parseConfiguration({ ...folders, EDGAR_CLI: 'bun main.ts' })).toMatchObject({
      ok: false,
      error: [{ code: 'error_configuration_invalid' }],
    });
  });

  test('takes the toolchain cache and the host go together, or neither', () => {
    const folders = {
      EDGAR_SESSION_ROOT: '/srv/e/sessions',
      EDGAR_SLOTS_ROOT: '/srv/e/slots',
      EDGAR_MIRRORS_ROOT: '/srv/e/mirrors',
      EDGAR_RUNS_ROOT: '/srv/e/runs',
      EDGAR_GUARD_ROOT: '/srv/e/guard',
      EDGAR_CLI: '/srv/e/bun',
    };
    const both = { ...folders, EDGAR_CACHE_ROOT: '/srv/e/cache', EDGAR_GO: '/usr/local/go/bin/go' };
    expect(parseConfiguration(both)).toMatchObject({
      ok: true,
      value: {
        sessions: { toolchains: { cacheRoot: '/srv/e/cache', go: '/usr/local/go/bin/go' } },
      },
    });
    const without = parseConfiguration(folders);
    expect(without.ok && without.value.sessions?.toolchains).toBe(undefined);
    const half = parseConfiguration({ ...folders, EDGAR_CACHE_ROOT: '/srv/e/cache' });
    expect(half.ok ? [] : half.error.map((entry) => entry.message)).toEqual([
      'EDGAR_GO: set EDGAR_CACHE_ROOT and EDGAR_GO together, or neither',
    ]);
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
