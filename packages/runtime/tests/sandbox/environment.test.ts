import { afterAll, describe, expect, test } from 'bun:test';
import { scriptsFolder, sessionEnvironment, toolchainFolder } from '../../src/sandbox/environment';

Bun.env['EDGAR_TEST_PARENT_SECRET'] = 'parent-secret-value';

/** One model provider, whose base URL and API key variables a session is given. */
const providers = [
  {
    variables: { baseUrl: 'MODEL_BASE_URL', apiKey: 'MODEL_API_KEY', subscriptions: [] },
    url: 'http://127.0.0.1:7001/model',
  },
];

afterAll(() => {
  delete Bun.env['EDGAR_TEST_PARENT_SECRET'];
});

describe('sessionEnvironment', () => {
  test('holds exactly the allowed variables, whatever the parent environment holds', () => {
    const environment = sessionEnvironment({
      slot: '/srv/slots/run-1',
      providers,
      sessionToken: 'session-token',
    });
    expect(environment).toEqual({
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: '/srv/slots/run-1/.git/edgar-home',
      LANG: 'C.UTF-8',
      TZ: 'UTC',
      EDGAR_AUTOMATED: '1',
      EDGAR_SESSION_TOKEN: 'session-token',
      MODEL_BASE_URL: 'http://127.0.0.1:7001/model',
      MODEL_API_KEY: 'session-token',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'safe.directory',
      GIT_CONFIG_VALUE_0: '/srv/slots/run-1',
    });
    expect(JSON.stringify(environment).includes('parent-secret-value')).toBe(false);
  });

  test("gives the runtime's own fixed variables, which never replace EDGAR's", () => {
    const environment = sessionEnvironment({
      slot: '/srv/slots/run-1',
      providers,
      sessionToken: 'session-token',
      runtime: {
        AGENT_HOME: '/var/tmp',
        PATH: '/tmp/bin',
        HOME: '/root',
        MODEL_API_KEY: 'real-key',
        GIT_CONFIG_COUNT: '0',
      },
    });
    expect(environment).toMatchObject({
      AGENT_HOME: '/var/tmp',
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: '/srv/slots/run-1/.git/edgar-home',
      MODEL_API_KEY: 'session-token',
      GIT_CONFIG_COUNT: '1',
    });
  });

  test('sends HTTPS through the registry tunnel and Go modules through the Go proxy only', () => {
    const environment = sessionEnvironment({
      slot: '/srv/slots/run-1',
      providers,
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
      providers,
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

  test('with a module cache and a module server, Go asks that server for what the cache lacks', () => {
    const environment = sessionEnvironment({
      slot: '/srv/slots/run-1',
      providers,
      sessionToken: 'session-token',
      registryProxyUrl: 'http://127.0.0.1:7002',
      goModCache: '/srv/cache/go/mod',
      goModules: {
        proxyUrl: 'http://127.0.0.1:7001/modules/session-token/go',
        privateModules: ['github.com/acme/billing-go', 'github.com/acme/go-lancedb'],
      },
    });
    expect(environment).toMatchObject({
      GOMODCACHE: '/srv/cache/go/mod',
      GOPROXY: 'http://127.0.0.1:7001/modules/session-token/go',
      GOSUMDB: 'sum.golang.org',
      GOTOOLCHAIN: 'local',
      GOFLAGS: '-mod=mod -buildvcs=false',
      GOPRIVATE: 'github.com/acme/billing-go,github.com/acme/go-lancedb',
      GONOPROXY: 'github.com/acme/billing-go,github.com/acme/go-lancedb',
      GONOSUMDB: 'github.com/acme/billing-go,github.com/acme/go-lancedb',
    });
  });

  test('names no private module when no mirror stands in for one', () => {
    const environment = sessionEnvironment({
      slot: '/srv/slots/run-1',
      providers,
      sessionToken: 'session-token',
      registryProxyUrl: 'http://127.0.0.1:7002',
      goModCache: '/srv/cache/go/mod',
      goModules: { proxyUrl: 'http://127.0.0.1:7001/modules/session-token/go', privateModules: [] },
    });
    expect([environment['GOPRIVATE'], environment['GONOPROXY'], environment['GONOSUMDB']]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  test('keeps the workspace scripts in the slot git folder, outside the session home', () => {
    expect(scriptsFolder('/srv/slots/run-1')).toBe('/srv/slots/run-1/.git/edgar-scripts');
  });

  test("names the project's cache folder as EDGAR_PROJECT_CACHE when there is one", () => {
    const environment = sessionEnvironment({
      slot: '/srv/slots/run-1',
      providers,
      sessionToken: 'session-token',
      projectCache: '/srv/cache/projects/qa',
    });
    expect(environment['EDGAR_PROJECT_CACHE']).toBe('/srv/cache/projects/qa');
  });
});
