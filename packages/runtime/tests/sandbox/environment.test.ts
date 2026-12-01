import { afterAll, describe, expect, test } from 'bun:test';
import { scriptsFolder, sessionEnvironment, toolchainFolder } from '../../src/sandbox/environment';

Bun.env['EDGAR_TEST_PARENT_SECRET'] = 'parent-secret-value';

afterAll(() => {
  delete Bun.env['EDGAR_TEST_PARENT_SECRET'];
});

describe('sessionEnvironment', () => {
  test('holds exactly the allowed variables, whatever the parent environment holds', () => {
    const environment = sessionEnvironment({
      slot: '/srv/slots/run-1',
      anthropicBaseUrl: 'http://127.0.0.1:7001/anthropic',
      openaiBaseUrl: 'http://127.0.0.1:7001/openai/v1',
      sessionToken: 'session-token',
    });
    expect(environment).toEqual({
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: '/srv/slots/run-1/.git/edgar-home',
      LANG: 'C.UTF-8',
      TZ: 'UTC',
      EDGAR_AUTOMATED: '1',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:7001/anthropic',
      OPENAI_BASE_URL: 'http://127.0.0.1:7001/openai/v1',
      ANTHROPIC_API_KEY: 'session-token',
      OPENAI_API_KEY: 'session-token',
      CODEX_HOME: '/var/tmp',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'safe.directory',
      GIT_CONFIG_VALUE_0: '/srv/slots/run-1',
    });
    expect(JSON.stringify(environment).includes('parent-secret-value')).toBe(false);
  });

  test("gives Codex the unit's private /var/tmp as its home, never the slot home other agent users wrote", () => {
    const environment = sessionEnvironment({
      slot: '/srv/slots/run-1',
      anthropicBaseUrl: 'http://127.0.0.1:7001/anthropic',
      openaiBaseUrl: 'http://127.0.0.1:7001/openai/v1',
      sessionToken: 'session-token',
    });
    expect(environment['CODEX_HOME']).toBe('/var/tmp');
    expect(environment['CODEX_HOME']?.startsWith(environment['HOME'] ?? '')).toBe(false);
  });

  test('sends HTTPS through the registry tunnel and Go modules through the Go proxy only', () => {
    const environment = sessionEnvironment({
      slot: '/srv/slots/run-1',
      anthropicBaseUrl: 'http://127.0.0.1:7001/anthropic',
      openaiBaseUrl: 'http://127.0.0.1:7001/openai/v1',
      sessionToken: 'session-token',
      registryProxyUrl: 'http://127.0.0.1:7002',
    });
    expect(environment).toMatchObject({
      HTTPS_PROXY: 'http://127.0.0.1:7002',
      https_proxy: 'http://127.0.0.1:7002',
      YARN_HTTPS_PROXY: 'http://127.0.0.1:7002',
      YARN_HTTP_PROXY: 'http://127.0.0.1:7002',
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
      GOPROXY: 'https://proxy.golang.org,off',
      GOSUMDB: 'sum.golang.org',
      GOFLAGS: '-mod=mod',
    });
  });

  test('with a module cache Edgar filled, Go reads only that cache and the toolchain linked in the slot', () => {
    const environment = sessionEnvironment({
      slot: '/srv/slots/run-1',
      anthropicBaseUrl: 'http://127.0.0.1:7001/anthropic',
      openaiBaseUrl: 'http://127.0.0.1:7001/openai/v1',
      sessionToken: 'session-token',
      registryProxyUrl: 'http://127.0.0.1:7002',
      goModCache: '/srv/cache/go/mod',
    });
    expect(environment).toMatchObject({
      GOMODCACHE: '/srv/cache/go/mod',
      GOPROXY: 'off',
      GOSUMDB: 'sum.golang.org',
      GOTOOLCHAIN: 'local',
      GOFLAGS: '-mod=mod -buildvcs=false',
    });
    expect(toolchainFolder('/srv/slots/run-1')).toBe('/srv/slots/run-1/.git/edgar-home/bin');
  });

  test('keeps the workspace scripts in the slot git folder, outside the session home', () => {
    expect(scriptsFolder('/srv/slots/run-1')).toBe('/srv/slots/run-1/.git/edgar-scripts');
  });

  test("names the project's cache folder as EDGAR_PROJECT_CACHE when there is one", () => {
    const environment = sessionEnvironment({
      slot: '/srv/slots/run-1',
      anthropicBaseUrl: 'http://127.0.0.1:7001/anthropic',
      openaiBaseUrl: 'http://127.0.0.1:7001/openai/v1',
      sessionToken: 'session-token',
      projectCache: '/srv/cache/projects/qa',
    });
    expect(environment['EDGAR_PROJECT_CACHE']).toBe('/srv/cache/projects/qa');
  });
});
