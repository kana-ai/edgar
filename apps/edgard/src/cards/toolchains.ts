import { describeThrown, fromPromise } from '@edgar/core';
import { toolchainFolder } from '@edgar/runtime';
import { mkdir, readFile, rm, stat, symlink } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { Toolchains } from '../configuration';
import type { Logger } from '../process/logger';
import type { HostEffects } from '../sessions/host';

/** Folders a Go module found there is never prepared from: vendored copies, test data and installed packages. */
const skipped = /(^|\/)(vendor|testdata|node_modules)\//;

/** The most modules prepared in one slot. */
const moduleLimit = 32;

/** The toolchain binaries linked into a slot. */
const goTools = ['go', 'gofmt'] as const;

/**
 * The Go module cache under the toolchain cache, which sessions read and never write.
 * @param cacheRoot The toolchain cache.
 * @returns The module cache.
 */
export function goModCache(cacheRoot: string): string {
  return join(cacheRoot, 'go', 'mod');
}

/**
 * The folder under the toolchain cache that holds one folder per project, which that project's setup steps write and its checks and sessions read.
 * @param cacheRoot The toolchain cache.
 * @returns The folder of the project caches.
 */
export function projectCaches(cacheRoot: string): string {
  return join(cacheRoot, 'projects');
}

/**
 * The environment the host's go runs with: the cache folders, the Go proxy and checksum database with no direct fetch from a repository, and a switch to whatever version a module asks for.
 * @param toolchains The cache and the host's go.
 * @returns The variables.
 */
function hostGoEnvironment(toolchains: Toolchains): Readonly<Record<string, string>> {
  const { cacheRoot } = toolchains;
  return {
    PATH: `${dirname(toolchains.go)}:/usr/bin:/bin`,
    HOME: join(cacheRoot, 'home'),
    GOMODCACHE: goModCache(cacheRoot),
    GOCACHE: join(cacheRoot, 'go', 'build'),
    GOPATH: join(cacheRoot, 'go', 'path'),
    GOTOOLCHAIN: 'auto',
    GOPROXY: 'https://proxy.golang.org',
    GOSUMDB: 'sum.golang.org',
  };
}

/** A repository the workspace mirrors on the host: its name, such as octo/web, its bare mirror, and where the mirror is fetched from. */
export interface Mirror {
  readonly name: string;
  readonly path: string;
  readonly url: string;
}

/** A required module the workspace's own mirror stands in for. */
export interface MirroredModule {
  readonly module: string;
  readonly mirror: string;
}

/**
 * Reads the module paths a go.mod requires, in single lines and in blocks, without their comments.
 * @param text The go.mod.
 * @returns The module paths.
 */
export function requiredModules(text: string): readonly string[] {
  const found: string[] = [];
  let block = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (block && line === ')') block = false;
    else if (block) found.push(line.split(/\s+/)[0] ?? '');
    else if (/^require\s*\($/.test(line)) block = true;
    else found.push(/^require\s+(\S+)\s/.exec(line)?.[1] ?? '');
  }
  return found.filter((path) => path !== '');
}

/**
 * Pairs each required module with the workspace mirror that stands in for it: a workspace mirror stands in for a private module of the same repository name, so a module whose last path element is the whole name of exactly one mirrored repository is fetched from that mirror. A name two mirrors share matches neither.
 * @param modules The required module paths.
 * @param mirrors The workspace's mirrors.
 * @returns The modules a mirror stands in for.
 */
export function mirroredModules(
  modules: readonly string[],
  mirrors: readonly Mirror[],
): readonly MirroredModule[] {
  const lastOf = (path: string) => path.split('/').at(-1) ?? '';
  return [...new Set(modules)].flatMap((module) => {
    const named = mirrors.filter((mirror) => lastOf(mirror.name) === lastOf(module));
    const [only] = named;
    return named.length === 1 && only !== undefined && module.includes('/')
      ? [{ module, mirror: only.path }]
      : [];
  });
}

/**
 * The variables that fetch the mirrored modules from their local mirrors and every other module as before: they are private to Go, so neither the Go proxy nor its checksum database is asked for them, and git reads each one's https URL from its mirror's folder, with no token and no network.
 * @param modules The modules a mirror stands in for.
 * @returns The variables, none when no module is mirrored.
 */
export function mirrorEnvironment(
  modules: readonly MirroredModule[],
): Readonly<Record<string, string>> {
  if (modules.length === 0) return {};
  const paths = modules.map(({ module }) => module).join(',');
  const rewrites = modules.flatMap(({ module, mirror }, index): (readonly [string, string])[] => [
    [`GIT_CONFIG_KEY_${index}`, `url.file://${mirror}.insteadOf`],
    [`GIT_CONFIG_VALUE_${index}`, `https://${module}`],
  ]);
  return {
    GOPRIVATE: paths,
    GONOSUMDB: paths,
    GOPROXY: 'https://proxy.golang.org,direct',
    GIT_CONFIG_COUNT: String(modules.length),
    ...Object.fromEntries(rewrites),
  };
}

/**
 * Tells whether a mirror exists on the host now, without fetching it.
 * @param mirror The mirror.
 * @returns Whether its folder is there.
 */
async function isPresent(mirror: Mirror): Promise<boolean> {
  const folder = await fromPromise(() => stat(mirror.path), describeThrown);
  return folder.ok && folder.value.isDirectory();
}

/**
 * Readies the mirror of each mirrored module, fetching it, or cloning it when no run has used its repository yet, and keeps the modules whose mirror is ready.
 * @param modules The mirrored modules.
 * @param mirrors The workspace's mirrors.
 * @param refresh Fetches one mirror and tells whether it is ready.
 * @param logger The logger.
 * @returns The modules whose mirror is ready.
 */
async function readyModules(
  modules: readonly MirroredModule[],
  mirrors: readonly Mirror[],
  refresh: (mirror: Mirror) => Promise<boolean>,
  logger: Logger,
): Promise<readonly MirroredModule[]> {
  const ready: MirroredModule[] = [];
  for (const entry of modules) {
    const mirror = mirrors.find((candidate) => candidate.path === entry.mirror);
    if (mirror !== undefined && (await refresh(mirror))) ready.push(entry);
    else logger.log('warn', 'workspace mirror not fetched', { module: entry.module });
  }
  if (ready.length > 0)
    logger.log('info', 'go modules fetched from workspace mirrors', {
      modules: ready.map(({ module }) => module).join(','),
    });
  return ready;
}

/**
 * Reads the modules every Go module of a slot requires; a go.mod that cannot be read requires nothing.
 * @param folders The module folders.
 * @returns The module paths.
 */
async function slotRequirements(folders: readonly string[]): Promise<readonly string[]> {
  const texts = await Promise.all(
    folders.map((folder) =>
      fromPromise(() => readFile(join(folder, 'go.mod'), 'utf8'), describeThrown),
    ),
  );
  return texts.flatMap((text) => (text.ok ? requiredModules(text.value) : []));
}

/**
 * Lists the folders of a slot's Go modules, outside vendored copies, test data and hidden folders.
 * shortcut: at most 32 modules; a larger repository prepares the first 32 found.
 * @param slot The slot.
 * @returns The module folders.
 */
async function goModules(slot: string): Promise<readonly string[]> {
  const found: string[] = [];
  const glob = new Bun.Glob('**/go.mod');
  for await (const path of glob.scan({ cwd: slot, onlyFiles: true, followSymlinks: false })) {
    if (skipped.test(path)) continue;
    found.push(join(slot, dirname(path)));
    if (found.length === moduleLimit) break;
  }
  return found;
}

/**
 * Reads a Go version's numbers, so go1.27.10 is newer than go1.27.3.
 * shortcut: a release candidate reads as its release; give it its own order when a project pins one.
 * @param version The version, as go env GOVERSION prints it.
 * @returns Its numbers.
 */
function versionNumbers(version: string): readonly number[] {
  const match = /^go(\d+)\.(\d+)(?:\.(\d+))?/.exec(version);
  return match === null ? [] : match.slice(1).map((part) => Number(part ?? 0));
}

/**
 * Tells whether one Go version is newer than another.
 * @param version The version.
 * @param than The version it is compared with.
 * @returns True when it is newer.
 */
function newer(version: string, than: string): boolean {
  const [left, right] = [versionNumbers(version), versionNumbers(than)];
  const at = left.findIndex((part, index) => part !== (right[index] ?? 0));
  return at !== -1 && (left[at] ?? 0) > (right[at] ?? 0);
}

/**
 * Builds the step that readies a slot's toolchains on the host, before any session runs in it: every Go module's dependencies and the toolchain it asks for are fetched into the cache and checked against Go's checksum database, and the newest toolchain any module asks for is linked first on the slot's PATH, since a newer Go builds every module that asks for an older one. Sessions cannot fetch either themselves.
 * A required module whose repository the workspace mirrors is fetched from that mirror instead, see mirroredModules. A module that cannot be fetched, such as a private one no mirror stands in for, is logged and the run goes on: Go then names what is missing in the check that needs it.
 * @param toolchains The cache and the host's go; without them nothing is prepared.
 * @param read Runs a host command and reads its output.
 * @param logger The logger.
 * @param mirrors The repositories the workspace mirrors on the host.
 * @param refresh Fetches a mirror a module needs and tells whether it is ready; by default only a mirror already on the host is.
 * @returns The step, which never fails the run.
 */
export function toolchainsOf(
  toolchains: Toolchains | undefined,
  read: HostEffects['read'],
  logger: Logger,
  mirrors: readonly Mirror[] = [],
  refresh: (mirror: Mirror) => Promise<boolean> = isPresent,
): (slot: string) => Promise<void> {
  if (toolchains === undefined) return () => Promise.resolve();
  const host = hostGoEnvironment(toolchains);
  return async (slot) => {
    let chosen: { readonly version: string; readonly root: string } | undefined;
    const folders = await goModules(slot);
    const mirrored = await readyModules(
      mirroredModules(await slotRequirements(folders), mirrors),
      mirrors,
      refresh,
      logger,
    );
    const environment = { ...host, ...mirrorEnvironment(mirrored) };
    for (const folder of folders) {
      const module = relative(slot, folder) || '.';
      const fetched = await read([toolchains.go, '-C', folder, 'mod', 'download'], environment);
      if (!fetched.ok)
        logger.log('warn', 'go modules not fetched', { module, reason: fetched.error });
      const facts = await read(
        [toolchains.go, '-C', folder, 'env', 'GOVERSION', 'GOROOT'],
        environment,
      );
      if (!facts.ok) {
        logger.log('warn', 'go toolchain not fetched', { module, reason: facts.error });
        continue;
      }
      const [version = '', root = ''] = facts.value.trim().split('\n');
      if (chosen === undefined || newer(version, chosen.version)) chosen = { version, root };
    }
    if (chosen === undefined) return;
    const { version, root } = chosen;
    const linked = await fromPromise(async () => {
      const folder = toolchainFolder(slot);
      await mkdir(folder, { recursive: true });
      for (const tool of goTools) {
        await rm(join(folder, tool), { force: true });
        await symlink(join(root, 'bin', tool), join(folder, tool));
      }
    }, describeThrown);
    if (linked.ok) logger.log('info', 'go toolchain ready', { version });
    else logger.log('warn', 'go toolchain not linked', { version, reason: linked.error });
  };
}
