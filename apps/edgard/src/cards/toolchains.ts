import type { Project } from '@edgar/configuration';
import { describeThrown, fromPromise, type Problem, type Result, type RunId } from '@edgar/core';
import { readWithin, toolchainFolder } from '@edgar/runtime';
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
 * The environment the installed go fetches modules with: the cache folders, and the Go proxy and checksum database with no direct fetch from a repository.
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
 * Fetches every Go module's dependencies into the cache with the installed go, checked against Go's checksum database; a required module whose repository the workspace mirrors comes from that mirror, see mirroredModules. A module that cannot be fetched, such as a private one no mirror stands in for, is logged and the run goes on: Go then names what is missing in the check that needs it.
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
      [join(bin, 'go'), '-C', folder, 'mod', 'download'],
      environment,
    );
    if (!fetched.ok)
      context.logger.log('warn', 'go modules not fetched', {
        module: relative(modules.slot, folder) || '.',
        reason: fetched.error,
      });
  }
}

/**
 * Builds the step that readies a slot's toolchains on the host, before any session runs in it, since sessions have no network to fetch them. Every tool the checkout pins, and the tool of every program a check or setup step runs that neither the session PATH nor the workspace scripts folder holds, is installed with mise into the cache, once per host, and its programs are linked first on the slot's PATH; then every Go module's dependencies are fetched with the installed go. A tool that cannot be installed is recorded with its problem and the run goes on: the check that needs it then fails and says what is missing.
 * @param context What the toolchains are readied with; without a toolchain cache nothing is prepared.
 * @returns The step, which never fails the run.
 */
export function toolchainsOf(context: ToolchainContext): Toolchain {
  const { toolchains } = context;
  if (toolchains === undefined) return () => Promise.resolve();
  const { cacheRoot } = toolchains;
  let mise: Promise<Result<string, Problem>> | undefined;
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
      await fetchModules(context, cacheRoot, go, { slot, folders, texts });
    await recordTools(context, run, installed, missing);
  };
}
