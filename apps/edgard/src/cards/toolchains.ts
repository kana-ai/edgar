import type { Project } from '@edgar/configuration';
import {
  describeThrown,
  fromPromise,
  fromThrowing,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import { readWithin, toolchainFolder } from '@edgar/runtime';
import { readFileSync } from 'node:fs';
import { mkdir, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { Toolchains } from '../configuration';
import type { Logger } from '../process/logger';
import type { HostEffects } from '../sessions/host';
import { installTool, readyMise, type Download, type InstalledTool } from './mise';
import { pinFiles, wantedTools, type ToolCommand, type WantedTool } from './pins';

/** Folders a Go module found there is never prepared from: vendored copies, test data and installed packages. */
const skipped = /(^|\/)(vendor|testdata|node_modules)\//;

/** The most modules prepared in one slot. */
const moduleLimit = 32;

/** The file in a run's folder that records the tools its checkout was readied with. */
const recordFile = 'toolchains.json';

/** The most module versions one host go command fetches. */
const versionBatch = 100;

/** How long a module version whose zip could not be fetched waits before the next try. */
const retryAfterMilliseconds = 86_400_000;

/** A Go module path: a lower-case host with a dot, then path elements of letters, digits and `._~-`, none starting with a dot; nothing Go reads as a list or a pattern. */
const modulePath = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*$/;

/**
 * The file in a slot's git folder that lists its private Go modules, one a line: written when the slot is readied, outside the session home, which units may write, inside the git folder, which the launcher mounts read-only, and read as each session starts.
 * @param slot The slot.
 * @returns The file.
 */
export function goPrivateFile(slot: string): string {
  return join(slot, '.git', 'edgar-go-private');
}

/**
 * Reads the private Go modules a slot was readied with; a slot readied with none, or with no Go module, has none.
 * @param slot The slot.
 * @returns The module paths.
 */
export function privateGoModules(slot: string): readonly string[] {
  const read = fromThrowing(() => readFileSync(goPrivateFile(slot), 'utf8'), describeThrown);
  return read.ok ? read.value.split('\n').filter((line) => line !== '') : [];
}

/**
 * Reads a module path or version from the escaped form of the Go proxy protocol and the module cache.
 * @param escaped The escaped text.
 * @returns The text with each `!` and letter back to the capital.
 */
export function unescapePath(escaped: string): string {
  return escaped.replace(/!([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

/**
 * Writes a module path or version in the escaped form of the module cache.
 * @param path The text.
 * @returns The text with each capital as `!` and the letter.
 */
function escapePath(path: string): string {
  return path.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);
}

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
 * The environment the installed go fetches modules with: the cache folders, and the Go proxy and checksum database with no direct fetch from a repository; only a private module, one a mirror stands in for, may be read with git.
 * @param cacheRoot The toolchain cache.
 * @param bin The folder of the installed go.
 * @returns The variables.
 */
export function hostGoEnvironment(
  cacheRoot: string,
  bin: string,
): Readonly<Record<string, string>> {
  return {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: join(cacheRoot, 'home'),
    GOMODCACHE: goModCache(cacheRoot),
    GOCACHE: join(cacheRoot, 'go', 'build'),
    GOPATH: join(cacheRoot, 'go', 'path'),
    GOTOOLCHAIN: 'local',
    GOPROXY: 'https://proxy.golang.org',
    GOSUMDB: 'sum.golang.org',
    GOVCS: 'private:git,public:off',
  };
}

/** A repository the workspace mirrors on the host: its name, such as octo/web, its bare mirror, where the mirror is fetched from, the module path its go.mod declares, when it was read, and whether that read failed. */
export interface Mirror {
  readonly name: string;
  readonly path: string;
  readonly url: string;
  readonly module?: string;
  /** Its go.mod could not be read, since it is not cloned yet or git failed, unlike a clone whose HEAD has no go.mod. */
  readonly unread?: true;
}

/** A required module the workspace's own mirror stands in for. */
export interface MirroredModule {
  readonly module: string;
  readonly mirror: string;
}

/**
 * Reads the module paths a go.mod requires, in single lines and in blocks, without their comments, keeping only Go module paths: a go.mod comes from the repository, and a path is later named in GOPRIVATE and a git rewrite.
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
  return found.filter((path) => modulePath.test(path));
}

/**
 * The module path a mirror stands in for: the one its own go.mod declares, which is what a go.mod naming the repository under a former owner uses, or else its URL's host, owner and name.
 * @param mirror The mirror.
 * @returns The module path.
 */
function mirrorModule(mirror: Mirror): string {
  if (mirror.module !== undefined) return mirror.module;
  const found = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[/:](.+?)(?:\.git)?\/?$/.exec(mirror.url);
  return found === null ? '' : `${found[1] ?? ''}/${found[2] ?? ''}`;
}

/**
 * Pairs each module path with the workspace mirror that stands in for it: the mirror whose module path the path is, or sits under, as a package or a major version does. A path two mirrors stand in for alike matches neither.
 * @param modules The module paths.
 * @param mirrors The workspace's mirrors.
 * @returns The modules a mirror stands in for.
 */
export function mirroredModules(
  modules: readonly string[],
  mirrors: readonly Mirror[],
): readonly MirroredModule[] {
  return [...new Set(modules)].flatMap((module) => {
    const under = mirrors
      .map((mirror) => ({ mirror, path: mirrorModule(mirror) }))
      .filter(({ path }) => path !== '' && (module === path || module.startsWith(`${path}/`)))
      .toSorted((a, b) => b.path.length - a.path.length);
    const [first, second] = under;
    return first !== undefined && first.path !== second?.path
      ? [{ module, mirror: first.mirror.path }]
      : [];
  });
}

/**
 * Reads the module path one mirror's go.mod declares on its default branch: git lists the go.mod of HEAD first, so a clone with none is told apart from a mirror git cannot read.
 * @param mirror The mirror.
 * @param read Runs a host command.
 * @returns The mirror with its module path, with none, or marked unread.
 */
async function declaredMirror(mirror: Mirror, read: ToolchainContext['read']): Promise<Mirror> {
  const git = (...args: string[]) =>
    read(['git', `--git-dir=${mirror.path}`, ...args], { PATH: '/usr/bin:/bin' });
  const listed = await git('ls-tree', '--name-only', 'HEAD', 'go.mod');
  if (!listed.ok) return { ...mirror, unread: true };
  if (listed.value.trim() === '') return mirror;
  const text = await git('show', 'HEAD:go.mod');
  if (!text.ok) return { ...mirror, unread: true };
  const module = /^module\s+"?([^"\s]+)"?\s*(\/\/.*)?$/m.exec(text.value)?.[1];
  const valid = module !== undefined && modulePath.test(module) && module.includes('/');
  return valid ? { ...mirror, module } : mirror;
}

/**
 * Reads the module path each mirror's go.mod declares on its default branch; a mirror not cloned yet, with no go.mod, or whose module line is not a Go module path with at least one path element keeps none. Two mirrors that declare the same path are logged, since that path then comes from neither.
 * @param mirrors The workspace's mirrors.
 * @param read Runs a host command.
 * @param logger The logger.
 * @returns The mirrors, with the module paths read.
 */
export async function declaredMirrors(
  mirrors: readonly Mirror[],
  read: ToolchainContext['read'],
  logger: Logger,
): Promise<readonly Mirror[]> {
  const declared: Mirror[] = [];
  for (const mirror of mirrors) declared.push(await declaredMirror(mirror, read));
  const modules = declared.flatMap(({ module }) => (module === undefined ? [] : [module]));
  for (const module of new Set(modules.filter((path, index) => modules.indexOf(path) !== index)))
    logger.log('warn', 'workspace mirrors declare the same go module', {
      module,
      mirrors: declared
        .filter((mirror) => mirror.module === module)
        .map(({ name }) => name)
        .join(','),
    });
  return declared;
}

/**
 * Keeps the module paths the mirrors declare for the Go module server, so it does not run git on every request: read again after ten minutes, or after 30 seconds while git cannot read a mirror, as before its first clone; a clone with no go.mod is a definite answer.
 * @param mirrors The workspace mirrors.
 * @param host Runs a host command, logs, and tells the time.
 * @returns The mirrors with their module paths, as last read.
 */
export function freshMirrors(
  mirrors: readonly Mirror[],
  host: {
    readonly read: ToolchainContext['read'];
    readonly logger: Logger;
    readonly now: () => number;
  },
): () => Promise<readonly Mirror[]> {
  let last: { readonly at: number; readonly mirrors: Promise<readonly Mirror[]> } | undefined;
  let incomplete = true;
  return () => {
    const age = incomplete ? 30_000 : 600_000;
    if (last === undefined || host.now() - last.at > age) {
      const read = declaredMirrors(mirrors, host.read, host.logger).then((found) => {
        incomplete = found.some(({ unread }) => unread === true);
        return found;
      });
      last = { at: host.now(), mirrors: read };
    }
    return last.mirrors;
  };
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
 * Reads the files a slot holds by path, skipping the ones it does not hold and any reached through a link.
 * @param paths The files, relative to the slot or absolute.
 * @param slot The slot.
 * @returns The texts by name.
 */
async function textsOf(
  paths: readonly string[],
  slot: string,
): Promise<ReadonlyMap<string, string>> {
  const texts = await Promise.all(
    paths.map(async (path) => {
      const read = await readWithin(slot, isAbsolute(path) ? relative(slot, path) : path);
      return read.ok && read.value !== null
        ? [[path, new TextDecoder().decode(read.value.bytes)] as const]
        : [];
    }),
  );
  return new Map(texts.flat());
}

/**
 * Lists a project's checks and setup steps, whose programs the checkout needs.
 * @param projects The workspace's projects.
 * @param project The project's name.
 * @returns The commands.
 */
function commandsOf(projects: readonly Project[], project: string): readonly ToolCommand[] {
  const file = projects.find((entry) => entry.file.project.name === project)?.file;
  return [
    ...(file?.checks ?? []).map(({ name, run }) => ({ kind: 'check' as const, name, run })),
    ...(file?.setup ?? []).map(({ name, run }) => ({ kind: 'setup' as const, name, run })),
  ];
}

/** What readies a slot's toolchains: the cache, the host commands and downloads, the logger, the workspace's projects, the PATH sessions see, the workspace scripts folder checks call by name, the runs folder the record goes to, and the workspace mirrors Go modules can come from. */
export interface ToolchainContext {
  readonly toolchains: Toolchains | undefined;
  readonly read: HostEffects['read'];
  readonly download: Download;
  readonly logger: Logger;
  readonly projects: readonly Project[];
  readonly searchPath: string;
  readonly scripts?: string | undefined;
  readonly runsRoot: string;
  readonly mirrors?: readonly Mirror[];
  /** Fetches a mirror a module needs and tells whether it is ready; by default only a mirror already on the host is. */
  readonly refresh?: (mirror: Mirror) => Promise<boolean>;
}

/** A tool that could not be installed, with why. */
interface MissingTool {
  readonly tool: WantedTool;
  readonly problem: Problem;
}

/** Readies a slot's toolchains for a project, recording them on the run when one is given. */
export type Toolchain = (slot: string, project: string, run?: RunId) => Promise<void>;

/**
 * Links every program of the installed tools, each executable file of their program folders, into the slot's toolchain folder; the first tool to provide a name keeps it, so a pinned tool wins over one a command asked for.
 * @param slot The slot.
 * @param tools The installed tools, pins first.
 * @returns Nothing, or why a link could not be made.
 */
async function linkTools(
  slot: string,
  tools: readonly InstalledTool[],
): Promise<Result<void, string>> {
  return fromPromise(async () => {
    const folder = toolchainFolder(slot);
    await mkdir(folder, { recursive: true });
    const linked = new Set<string>();
    for (const bin of tools.flatMap((tool) => tool.folders))
      for (const name of await readdir(bin)) {
        const target = join(bin, name);
        const found = await stat(target);
        if (linked.has(name) || !found.isFile() || (found.mode & 0o111) === 0) continue;
        linked.add(name);
        await rm(join(folder, name), { force: true });
        await symlink(target, join(folder, name));
      }
  }, describeThrown);
}

/**
 * Installs each tool in turn, after readying mise once; when mise cannot be readied, every tool is missing for that reason.
 * @param context What the toolchains are readied with.
 * @param cacheRoot The toolchain cache.
 * @param mise Readies mise.
 * @param tools The tools.
 * @returns The installed tools and the missing ones.
 */
async function installAll(
  context: ToolchainContext,
  cacheRoot: string,
  mise: () => Promise<Result<string, Problem>>,
  tools: readonly WantedTool[],
): Promise<{
  readonly installed: readonly InstalledTool[];
  readonly missing: readonly MissingTool[];
}> {
  const installed: InstalledTool[] = [];
  const missing: MissingTool[] = [];
  if (tools.length === 0) return { installed, missing };
  const ready = await mise();
  for (const tool of tools) {
    const done = ready.ok ? await installTool(ready.value, cacheRoot, context.read, tool) : ready;
    if (done.ok) installed.push(done.value);
    else missing.push({ tool, problem: done.error });
  }
  return { installed, missing };
}

/**
 * Logs what a slot was readied with and writes it to the run's folder, where the run's files are read: each installed tool with the version asked for, the version picked and what asked for it, and each missing tool with its problem.
 * @param context What the toolchains are readied with.
 * @param run The run, if the slot is a run's own.
 * @param installed The installed tools.
 * @param missing The missing tools.
 * @returns Once logged and written.
 */
async function recordTools(
  context: ToolchainContext,
  run: RunId | undefined,
  installed: readonly InstalledTool[],
  missing: readonly MissingTool[],
): Promise<void> {
  const { logger } = context;
  for (const { name, version, source } of installed)
    logger.log('info', 'tool installed', { tool: name, version, source });
  for (const { tool, problem } of missing)
    logger.log('warn', 'tool not installed', {
      tool: tool.name,
      code: problem.code,
      reason: problem.message,
    });
  if (run === undefined) return;
  const record = {
    tools: installed.map(({ name, asked, version, source }) => ({ name, asked, version, source })),
    missing: missing.map(({ tool, problem }) => ({ ...tool, ...problem })),
  };
  const folder = join(context.runsRoot, run);
  const written = await fromPromise(async () => {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, recordFile), `${JSON.stringify(record, null, 2)}\n`);
  }, describeThrown);
  if (!written.ok) logger.log('warn', 'toolchains not recorded', { run, reason: written.error });
}

/**
 * Fetches every Go module's whole module graph into the cache with the installed go, checked against Go's checksum database, then the zip of every version the cache holds only the go.mod of; a required module whose repository the workspace mirrors comes from that mirror, see mirroredModules. A module that cannot be fetched, such as a private one no mirror stands in for, is logged and the run goes on: Go then names what is missing in the check that needs it.
 * @param context What the toolchains are readied with.
 * @param cacheRoot The toolchain cache.
 * @param go The installed go.
 * @param modules The module folders and their go.mod files.
 * @returns Once every module was tried.
 */
async function fetchModules(
  context: ToolchainContext,
  cacheRoot: string,
  go: InstalledTool,
  modules: {
    readonly slot: string;
    readonly folders: readonly string[];
    readonly texts: readonly string[];
    readonly failed: Map<string, number>;
  },
): Promise<void> {
  const bin = go.folders.find((folder) => folder.endsWith('/bin')) ?? go.folders[0] ?? '';
  const mirrors = context.mirrors ?? [];
  const mirrored = await readyModules(
    mirroredModules(modules.texts.flatMap(requiredModules), mirrors),
    mirrors,
    context.refresh ?? isPresent,
    context.logger,
  );
  const environment = { ...hostGoEnvironment(cacheRoot, bin), ...mirrorEnvironment(mirrored) };
  for (const folder of modules.folders) {
    const fetched = await context.read(
      [join(bin, 'go'), '-C', folder, 'mod', 'download', 'all'],
      environment,
    );
    if (!fetched.ok)
      context.logger.log('warn', 'go modules not fetched', {
        module: relative(modules.slot, folder) || '.',
        reason: fetched.error,
      });
  }
  await fetchZips(context, { cacheRoot, go: join(bin, 'go'), environment }, modules);
}

/** The installed go a slot's modules are fetched with: the toolchain cache, its go and its variables. */
interface GoFetch {
  readonly cacheRoot: string;
  readonly go: string;
  readonly environment: Readonly<Record<string, string>>;
}

/**
 * Lists the versions in the module graphs of a slot's Go modules whose go.mod the cache holds without their zip: go reads the go.mod of every version in a graph, and fetches the zip only of the versions it builds. A module a workspace mirror stands in for is left out.
 * @param context What the toolchains are readied with.
 * @param fetch The installed go.
 * @param folders The slot's Go module folders.
 * @returns Each version as `module@version`, sorted.
 */
async function zipless(
  context: ToolchainContext,
  fetch: GoFetch,
  folders: readonly string[],
): Promise<readonly string[]> {
  const named = new Set<string>();
  for (const folder of folders) {
    const graph = await context.read([fetch.go, '-C', folder, 'mod', 'graph'], fetch.environment);
    for (const entry of graph.ok ? graph.value.split(/\s+/) : []) named.add(entry);
  }
  const versions: string[] = [];
  for (const entry of named) {
    const [module = '', version = ''] = entry.split('@');
    const mirrored = mirroredModules([module], context.mirrors ?? []).length > 0;
    if (!modulePath.test(module) || !/^v[0-9A-Za-z.+-]+$/.test(version) || mirrored) continue;
    const [mod, zip] = [
      cached(fetch.cacheRoot, entry, 'mod'),
      cached(fetch.cacheRoot, entry, 'zip'),
    ];
    if ((await mod.exists()) && !(await zip.exists())) versions.push(entry);
  }
  return versions.toSorted();
}

/**
 * Finds one file of a module version in the module cache.
 * @param cacheRoot The toolchain cache.
 * @param entry The version, as `module@version`.
 * @param extension The file: `mod` or `zip`.
 * @returns The file.
 */
function cached(
  cacheRoot: string,
  entry: string,
  extension: 'mod' | 'zip',
): ReturnType<typeof Bun.file> {
  const [module = '', version = ''] = entry.split('@');
  const folder = join(goModCache(cacheRoot), 'cache', 'download', escapePath(module), '@v');
  return Bun.file(join(folder, `${escapePath(version)}.${extension}`));
}

/**
 * Fetches the zip of every version in the slot's module graphs whose go.mod the cache holds alone, so the cache never holds a go.mod without its zip. A session's go reads the cache it may not write: for a version it lacks entirely it asks the Go module server, but for a version whose go.mod is there it goes straight to the zip and fails on the read-only cache, as after an upgrade that builds a version the graph only named before. Versions are fetched 100 to a command; a version whose zip is still missing after its command is logged and tried again only a day later.
 * @param context What the toolchains are readied with.
 * @param fetch The installed go.
 * @param modules The slot's Go module folders, and when each failed version last failed.
 * @returns Once every version was tried.
 */
async function fetchZips(
  context: ToolchainContext,
  fetch: GoFetch,
  modules: { readonly folders: readonly string[]; readonly failed: Map<string, number> },
): Promise<void> {
  const environment = { ...fetch.environment, GOWORK: 'off' };
  const due = (await zipless(context, fetch, modules.folders)).filter(
    (version) => Date.now() - (modules.failed.get(version) ?? 0) >= retryAfterMilliseconds,
  );
  for (let start = 0; start < due.length; start += versionBatch) {
    const batch = due.slice(start, start + versionBatch);
    const fetched = await context.read(
      [fetch.go, '-C', fetch.cacheRoot, 'mod', 'download', ...batch],
      environment,
    );
    const missing: string[] = [];
    for (const version of batch)
      if (await cached(fetch.cacheRoot, version, 'zip').exists()) modules.failed.delete(version);
      else missing.push(version);
    for (const version of missing) modules.failed.set(version, Date.now());
    if (missing.length > 0)
      context.logger.log('warn', 'go module zips not fetched', {
        versions: missing.join(','),
        reason: fetched.ok ? 'go left no zip' : fetched.error,
      });
  }
}

/**
 * Writes the slot's private Go modules: every required module a workspace mirror stands in for, by the rule of mirroredModules, whether that mirror is ready or not, so a session's go never asks the Go proxy or its checksum database for one.
 * @param context What the toolchains are readied with.
 * @param slot The slot.
 * @param texts The slot's go.mod files.
 * @returns Once written; a file that cannot be written is logged.
 */
async function recordPrivate(
  context: ToolchainContext,
  slot: string,
  texts: readonly string[],
): Promise<void> {
  const modules = mirroredModules(texts.flatMap(requiredModules), context.mirrors ?? []);
  const lines = modules.map(({ module }) => `${module}\n`).join('');
  const written = await fromPromise(async () => {
    await mkdir(dirname(goPrivateFile(slot)), { recursive: true });
    await writeFile(goPrivateFile(slot), lines);
  }, describeThrown);
  if (!written.ok)
    context.logger.log('warn', 'private go modules not recorded', { reason: written.error });
}

/**
 * Builds the step that readies a slot's toolchains on the host, before any session runs in it, since sessions reach no outside host but the package registries, which serve no toolchain downloads. Every tool the checkout pins, and the tool of every program a check or setup step runs that neither the session PATH nor the workspace scripts folder holds, is installed with mise into the cache, once per host, and its programs are linked first on the slot's PATH; then every Go module's dependencies are fetched with the installed go. A tool that cannot be installed is recorded with its problem and the run goes on: the check that needs it then fails and says what is missing.
 * shortcut: the memory of failed module zips lives in the process, so a restart tries each once more; persist it if restarts become frequent.
 * @param context What the toolchains are readied with; without a toolchain cache nothing is prepared.
 * @returns The step, which never fails the run.
 */
export function toolchainsOf(context: ToolchainContext): Toolchain {
  const { toolchains } = context;
  if (toolchains === undefined) return () => Promise.resolve();
  const { cacheRoot } = toolchains;
  let mise: Promise<Result<string, Problem>> | undefined;
  const failed = new Map<string, number>();
  const readied = async () => {
    mise ??= readyMise(cacheRoot, context.download);
    const ready = await mise;
    if (!ready.ok) mise = undefined;
    return ready;
  };
  return async (slot, project, run) => {
    const folders = await goModules(slot);
    const goFiles = await textsOf(
      folders.map((folder) => join(folder, 'go.mod')),
      slot,
    );
    const texts = [...goFiles.values()];
    const declared =
      folders.length > 0
        ? {
            ...context,
            mirrors: await declaredMirrors(context.mirrors ?? [], context.read, context.logger),
          }
        : context;
    if (folders.length > 0) await recordPrivate(declared, slot, texts);
    const search = [join(slot, 'node_modules', '.bin'), context.scripts, context.searchPath]
      .filter((folder) => folder !== undefined)
      .join(':');
    const tools = wantedTools(
      await textsOf(pinFiles, slot),
      texts,
      commandsOf(context.projects, project),
      (program) => Bun.which(program, { PATH: search }) !== null,
    );
    const { installed, missing } = await installAll(context, cacheRoot, readied, tools);
    const linked = await linkTools(slot, installed);
    if (!linked.ok) context.logger.log('warn', 'tools not linked', { reason: linked.error });
    const go = installed.find((tool) => tool.name === 'go');
    if (go !== undefined && folders.length > 0)
      await fetchModules(declared, cacheRoot, go, { slot, folders, texts, failed });
    await recordTools(context, run, installed, missing);
  };
}
