import {
  describeThrown,
  err,
  fromPromise,
  ok,
  problem,
  type Problem,
  type Result,
} from '@edgar/core';
import { createHash } from 'node:crypto';
import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { errors } from '../error';
import type { HostEffects } from '../sessions/host';
import type { WantedTool } from './pins';

/** A mise release: its version and the SHA-256 of its static Linux builds by processor. */
interface MiseRelease {
  readonly version: string;
  readonly sha256: Readonly<Record<'x64' | 'arm64', string>>;
}

/** The mise release that installs tools, with the SHA-256 its SHASUMS256.txt lists for each static Linux build. */
const pinned: MiseRelease = {
  version: '2026.11.14',
  sha256: {
    x64: '3b2dbc7011bfd96c4b1160db2bca9f0937f226cc61ae5beddfd1fec536e81b2a',
    arm64: '7a5252b6a4f30baa96486234e9f217c9f9aaef2343f32b744cd1a54fb4248268',
  },
};

/**
 * The backends mise may not use: every one but aqua, whose downloads mise checks against the checksums the aqua registry holds, and mise's own core tools. The others run a package manager or a plugin's scripts on the host.
 * shortcut: the list is the pinned release's `mise backends ls`; read it again when the pin moves.
 */
const disabledBackends = [
  'asdf',
  'cargo',
  'conda',
  'dotnet',
  'forgejo',
  'gem',
  'github',
  'gitlab',
  'go',
  'http',
  'npm',
  'packslip',
  'pypi',
  's3',
  'spinel',
  'spm',
  'ubi',
  'vfox',
];

/** Downloads a file and resolves its bytes, or why it could not. */
export type Download = (url: string) => Promise<Result<Uint8Array, string>>;

/** A tool mise installed: what was asked for and by what, the version mise picked, and the folders its programs are in. */
export interface InstalledTool {
  readonly name: string;
  readonly asked: string;
  readonly version: string;
  readonly source: string;
  readonly folders: readonly string[];
}

/**
 * Downloads a file over HTTPS, within five minutes.
 * @param url The file's URL.
 * @returns Its bytes, or why it could not be downloaded.
 */
export async function download(url: string): Promise<Result<Uint8Array, string>> {
  const fetched = await fromPromise(async () => {
    const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
    return response.ok
      ? new Uint8Array(await response.arrayBuffer())
      : `it answered ${response.status}`;
  }, describeThrown);
  if (!fetched.ok) return fetched;
  return typeof fetched.value === 'string' ? err(fetched.value) : ok(fetched.value);
}

/**
 * Readies the pinned mise in the toolchain cache: a copy already there is used, else the build for this processor is downloaded from the mise release, checked against its pinned SHA-256 and saved, so a download that does not match is never run.
 * @param cacheRoot The toolchain cache.
 * @param fetchFile Downloads the build.
 * @param processor The processor, as process.arch names it.
 * @param release The release; the pinned one unless a test gives another.
 * @returns The path of mise, or error_toolchain_installer_unavailable.
 */
export async function readyMise(
  cacheRoot: string,
  fetchFile: Download,
  processor: string = process.arch,
  release: MiseRelease = pinned,
): Promise<Result<string, Problem>> {
  const { version } = release;
  const unavailable = (reason: string) =>
    err(problem(errors, 'error_toolchain_installer_unavailable', { version, reason }));
  const target = processor === 'x64' || processor === 'arm64' ? processor : undefined;
  if (target === undefined) return unavailable(`it has no Linux build for ${processor}`);
  const path = join(cacheRoot, 'mise', version, 'mise');
  const found = await fromPromise(() => stat(path), describeThrown);
  if (found.ok && found.value.isFile()) return ok(path);
  const build = `mise-v${version}-linux-${target}-musl`;
  const bytes = await fetchFile(
    `https://github.com/jdx/mise/releases/download/v${version}/${build}`,
  );
  if (!bytes.ok) return unavailable(bytes.error);
  if (createHash('sha256').update(bytes.value).digest('hex') !== release.sha256[target])
    return unavailable('the download does not have the pinned SHA-256');
  const saved = await fromPromise(async () => {
    const part = `${path}.${crypto.randomUUID()}.part`;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(part, bytes.value, { mode: 0o755 });
    await rename(part, path);
  }, describeThrown);
  return saved.ok ? ok(path) : unavailable(saved.error);
}

/**
 * The environment mise runs with: its folders under the toolchain cache, so each version of a tool is installed once per host, no configuration file of the host, the user or a repository, only the aqua and core backends, and no prompt.
 * @param cacheRoot The toolchain cache.
 * @returns The variables.
 */
function miseEnvironment(cacheRoot: string): Readonly<Record<string, string>> {
  const home = join(cacheRoot, 'mise');
  return {
    PATH: '/usr/bin:/bin',
    HOME: join(cacheRoot, 'home'),
    MISE_DATA_DIR: join(home, 'data'),
    MISE_CACHE_DIR: join(home, 'cache'),
    MISE_STATE_DIR: join(home, 'state'),
    MISE_CONFIG_DIR: join(home, 'config'),
    MISE_SYSTEM_DIR: join(home, 'system'),
    MISE_CEILING_PATHS: cacheRoot,
    MISE_DISABLE_BACKENDS: disabledBackends.join(','),
    MISE_PARANOID: '1',
    MISE_YES: '1',
    NO_COLOR: '1',
  };
}

/**
 * Keeps mise's own reason from a failed command's output: its first error line, else the output as it is.
 * @param reason Why the command failed, with what it wrote.
 * @returns The reason.
 */
function miseReason(reason: string): string {
  return /mise ERROR (.+)/.exec(reason)?.[1]?.trim() ?? reason;
}

/**
 * Installs one tool with mise: picks the newest version that matches what was asked, installs it into the cache unless it is there, and reads the folders of its programs.
 * @param mise The path of mise.
 * @param cacheRoot The toolchain cache.
 * @param read Runs a host command and reads its output.
 * @param tool The tool.
 * @returns The installed tool, or error_toolchain_not_installed.
 */
export async function installTool(
  mise: string,
  cacheRoot: string,
  read: HostEffects['read'],
  tool: WantedTool,
): Promise<Result<InstalledTool, Problem>> {
  const environment = miseEnvironment(cacheRoot);
  const run = (words: readonly string[]) =>
    read([mise, '--cd', join(cacheRoot, 'mise'), ...words], environment);
  const failed = (reason: string) =>
    err(
      problem(errors, 'error_toolchain_not_installed', {
        tool: tool.name,
        version: tool.version,
        source: tool.source,
        reason: miseReason(reason),
      }),
    );
  const asked = tool.version === 'latest' ? tool.name : `${tool.name}@${tool.version}`;
  const latest = await run(['latest', asked]);
  if (!latest.ok) return failed(latest.error);
  const version = latest.value.trim();
  if (!/^[a-z0-9][a-z0-9._+-]*$/i.test(version))
    return failed('the registry holds no such version');
  const spec = `${tool.name}@${version}`;
  const installed = await run(['install', spec]);
  if (!installed.ok) return failed(installed.error);
  const paths = await run(['bin-paths', spec]);
  if (!paths.ok) return failed(paths.error);
  const folders = paths.value
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return ok({ name: tool.name, asked: tool.version, version, source: tool.source, folders });
}
