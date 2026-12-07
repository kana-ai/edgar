import { join } from 'node:path';
import type { ProviderVariables } from '../port/provider';

/** The only PATH a session sees. */
export const sessionPath = '/usr/local/bin:/usr/bin:/bin';

/** The variable a session's own token is in, which `edgar tools` proves itself with. */
export const sessionTokenVariable = 'EDGAR_SESSION_TOKEN';

/** The Go module server a session's go asks, under the session's token, and the module paths it keeps private. */
interface GoModules {
  readonly proxyUrl: string;
  readonly privateModules: readonly string[];
}

/**
 * The variables that point go at the Go module server, keeping the private modules from it and from the checksum database.
 * @param modules The server and the private modules.
 * @returns The variables.
 */
function goModuleEnvironment(modules: GoModules): Readonly<Record<string, string>> {
  const paths = modules.privateModules.join(',');
  return {
    GOPROXY: modules.proxyUrl,
    ...(paths === '' ? {} : { GOPRIVATE: paths, GONOPROXY: paths, GONOSUMDB: paths }),
  };
}

/** What a session's environment is built from; nothing of edgard's own environment is read. */
export interface EnvironmentInput {
  readonly slot: string;
  /** Each model provider's variables, with the proxy URL its clients are given. */
  readonly providers: readonly { readonly variables: ProviderVariables; readonly url: string }[];
  readonly sessionToken: string;
  /** The runtime's own fixed variables, which never replace EDGAR's. */
  readonly runtime?: Readonly<Record<string, string>> | undefined;
  /** The registry tunnel's URL; without it the session reaches no registry. */
  readonly registryProxyUrl?: string;
  /** The Go module cache Edgar filled on the host for this slot; with it Go works offline. */
  readonly goModCache?: string | undefined;
  /** The Go module server that fetches into that cache what it lacks, and the slot's private modules, which never go to it or to the checksum database; without it Go reads only the cache. */
  readonly goModules?: GoModules | undefined;
  /** The project's cache folder, which setup steps fill and sessions read. */
  readonly projectCache?: string | undefined;
}

/**
 * The variables that let git read a slot: sessions run as a pool user, and git refuses a repository another user owns unless it is named safe, so the slot, and only the slot, is named safe for the command.
 * @param slot The slot.
 * @returns The variables.
 */
export function slotTrust(slot: string): Readonly<Record<string, string>> {
  return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: slot };
}

/**
 * The folder in a slot's home that holds the toolchains Edgar prepared for that slot; it comes first on every session's PATH.
 * @param slot The slot.
 * @returns The folder.
 */
export function toolchainFolder(slot: string): string {
  return join(slot, '.git', 'edgar-home', 'bin');
}

/**
 * The folder in a slot's git folder that holds the read-only copies of the workspace scripts; it comes first on every project check's PATH. It sits outside the session home, which every unit may write, inside the git folder, which the launcher mounts read-only in every unit.
 * @param slot The slot.
 * @returns The folder.
 */
export function scriptsFolder(slot: string): string {
  return join(slot, '.git', 'edgar-scripts');
}

/**
 * The variables that send package managers through the registry tunnel: HTTPS through it and the loopback model proxy around it. Yarn 2 and later read only their own proxy variables, so those are set too. Go needs more than the tunnel allows, since the Go proxy serves its downloads from a storage host the tunnel refuses; so with a cache Edgar filled on the host, Go reads that cache, verifies modules by go.sum and the checksum database, and uses the toolchain on PATH without switching, and it asks the module server, when there is one, for a version the cache lacks, which edgard fetches into the cache on the host; with no module server it reads only the cache. With no cache, Go asks the Go proxy and its checksum database only.
 * @param proxyUrl The registry tunnel's URL.
 * @param goModCache The Go module cache Edgar filled on the host, if any.
 * @param goModules The Go module server that fetches into that cache, and the private modules, if any.
 * @returns The variables.
 */
export function registryEnvironment(
  proxyUrl: string,
  goModCache?: string,
  goModules?: GoModules,
): Readonly<Record<string, string>> {
  const local = '127.0.0.1,localhost';
  return {
    HTTPS_PROXY: proxyUrl,
    https_proxy: proxyUrl,
    YARN_HTTPS_PROXY: proxyUrl,
    YARN_HTTP_PROXY: proxyUrl,
    NO_PROXY: local,
    no_proxy: local,
    GOSUMDB: 'sum.golang.org',
    ...(goModCache === undefined
      ? { GOPROXY: 'https://proxy.golang.org,off', GOFLAGS: '-mod=mod' }
      : {
          GOMODCACHE: goModCache,
          GOPROXY: 'off',
          GOTOOLCHAIN: 'local',
          GOFLAGS: '-mod=mod -buildvcs=false',
          ...(goModules === undefined ? {} : goModuleEnvironment(goModules)),
        }),
  };
}

/**
 * Builds a session's environment from nothing: a fixed PATH, HOME inside the slot's git folder so it never shows in a diff, the runtime's own fixed variables, which never replace EDGAR's, the proxy base URLs, the session token in place of every API key, the registry tunnel when there is one, and the project's cache folder as EDGAR_PROJECT_CACHE when there is one.
 * @param input The slot, each model provider's variables and proxy URL, the session token and the registry tunnel's URL.
 * @returns The variables, and no others.
 */
export function sessionEnvironment(input: EnvironmentInput): Readonly<Record<string, string>> {
  return {
    ...input.runtime,
    PATH: sessionPath,
    HOME: join(input.slot, '.git', 'edgar-home'),
    LANG: 'C.UTF-8',
    TZ: 'UTC',
    EDGAR_AUTOMATED: '1',
    [sessionTokenVariable]: input.sessionToken,
    ...Object.fromEntries(
      input.providers.flatMap(({ variables, url }) => [
        [variables.baseUrl, url],
        [variables.apiKey, input.sessionToken],
      ]),
    ),
    ...(input.slot === '' ? {} : slotTrust(input.slot)),
    ...(input.registryProxyUrl === undefined
      ? {}
      : registryEnvironment(input.registryProxyUrl, input.goModCache, input.goModules)),
    ...(input.projectCache === undefined ? {} : { EDGAR_PROJECT_CACHE: input.projectCache }),
  };
}
