import { afterAll, describe, expect, test } from 'bun:test';
import { err, ok, type Result } from '@edgar/core';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installTool, readyMise } from '../../src/cards/mise';

const root = await mkdtemp(join(tmpdir(), 'edgar-mise-'));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const build = new TextEncoder().encode('a mise build');

/**
 * Builds a release whose pinned SHA-256 is that of the fake build.
 * @returns The release.
 */
function releaseOfBuild() {
  const sha = createHash('sha256').update(build).digest('hex');
  return { version: '2026.11.14', sha256: { x64: sha, arm64: sha } };
}

/**
 * Builds a fake download that answers one result and counts its calls.
 * @param answer What every download resolves.
 * @returns The download and the URLs asked.
 */
function downloadOf(answer: Result<Uint8Array, string>) {
  const asked: string[] = [];
  const fetchFile = async (url: string): Promise<Result<Uint8Array, string>> => {
    asked.push(url);
    return answer;
  };
  return { fetchFile, asked };
}

describe('readyMise', () => {
  test('saves a download that has the pinned SHA-256, runnable, and uses the saved copy after', async () => {
    const cache = join(root, 'fresh');
    const { fetchFile, asked } = downloadOf(ok(build));
    const ready = await readyMise(cache, fetchFile, 'arm64', releaseOfBuild());
    const path = join(cache, 'mise', '2026.11.14', 'mise');
    expect(ready).toEqual({ ok: true, value: path });
    expect(((await stat(path)).mode & 0o777).toString(8)).toBe('755');
    expect(await readyMise(cache, fetchFile, 'arm64', releaseOfBuild())).toEqual(ready);
    expect(asked).toEqual([
      'https://github.com/jdx/mise/releases/download/v2026.11.14/mise-v2026.11.14-linux-arm64-musl',
    ]);
  });

  test('never saves a download whose SHA-256 is not the pinned one', async () => {
    const cache = join(root, 'tampered');
    const { fetchFile } = downloadOf(ok(new TextEncoder().encode('something else')));
    const ready = await readyMise(cache, fetchFile, 'x64', releaseOfBuild());
    expect(ready).toMatchObject({
      ok: false,
      error: { code: 'error_toolchain_installer_unavailable' },
    });
    expect(await Bun.file(join(cache, 'mise', '2026.11.14', 'mise')).exists()).toBe(false);
  });

  test('says why when the download fails or the processor has no build', async () => {
    const failed = downloadOf(err('it answered 503'));
    expect(await readyMise(join(root, 'offline'), failed.fetchFile, 'x64')).toMatchObject({
      ok: false,
      error: { code: 'error_toolchain_installer_unavailable' },
    });
    expect(await readyMise(join(root, 'other'), failed.fetchFile, 'ia32')).toMatchObject({
      ok: false,
      error: { code: 'error_toolchain_installer_unavailable' },
    });
    expect(failed.asked).toHaveLength(1);
  });

  test('uses a copy already in the cache without downloading', async () => {
    const cache = join(root, 'kept');
    await mkdir(join(cache, 'mise', '2026.11.14'), { recursive: true });
    await writeFile(join(cache, 'mise', '2026.11.14', 'mise'), build);
    const { fetchFile, asked } = downloadOf(err('offline'));
    expect(await readyMise(cache, fetchFile, 'x64')).toMatchObject({ ok: true });
    expect(asked).toEqual([]);
  });
});

/**
 * Builds a fake mise: the answer of each subcommand, and every command and environment it ran with.
 * @param answers The answer of each subcommand, by its name.
 * @returns The read effect and its calls.
 */
function miseWith(answers: Readonly<Record<string, Result<string, string>>>) {
  const calls: (readonly string[])[] = [];
  const environments: Readonly<Record<string, string>>[] = [];
  const read = async (
    argv: readonly string[],
    environment: Readonly<Record<string, string>>,
  ): Promise<Result<string, string>> => {
    calls.push(argv);
    environments.push(environment);
    return answers[argv[3] ?? ''] ?? err('it exited 2');
  };
  return { read, calls, environments };
}

const actionlint = { name: 'actionlint', version: 'latest', source: 'check lint' };

describe('installTool', () => {
  test('picks the newest version, installs it in the cache and reads the folders of its programs', async () => {
    const mise = miseWith({
      latest: ok('1.7.12\n'),
      install: ok(''),
      'bin-paths': ok('/c/mise/data/installs/actionlint/1.7.12\n'),
    });
    expect(await installTool('/c/mise/m', '/c', mise.read, actionlint)).toEqual({
      ok: true,
      value: {
        name: 'actionlint',
        asked: 'latest',
        version: '1.7.12',
        source: 'check lint',
        folders: ['/c/mise/data/installs/actionlint/1.7.12'],
      },
    });
    expect(mise.calls).toEqual([
      ['/c/mise/m', '--cd', '/c/mise', 'latest', 'actionlint'],
      ['/c/mise/m', '--cd', '/c/mise', 'install', 'actionlint@1.7.12'],
      ['/c/mise/m', '--cd', '/c/mise', 'bin-paths', 'actionlint@1.7.12'],
    ]);
    const [environment] = mise.environments;
    expect(environment).toMatchObject({ MISE_DATA_DIR: '/c/mise/data', MISE_PARANOID: '1' });
    const disabled = (environment?.['MISE_DISABLE_BACKENDS'] ?? '').split(',');
    expect(disabled).toContain('asdf');
    expect(disabled).toContain('npm');
    expect(disabled).not.toContain('aqua');
    expect(disabled).not.toContain('core');
  });

  test('asks for the pinned version, and names the tool when mise cannot install it', async () => {
    const go = { name: 'go', version: '1.24', source: 'go.mod' };
    const unknown = miseWith({
      latest: err('it exited 1: mise ERROR make is not in the registry'),
    });
    expect(await installTool('/c/mise/m', '/c', unknown.read, go)).toMatchObject({
      ok: false,
      error: { code: 'error_toolchain_not_installed' },
    });
    expect(unknown.calls[0]).toEqual(['/c/mise/m', '--cd', '/c/mise', 'latest', 'go@1.24']);
    const none = miseWith({ latest: ok('\n'), install: ok(''), 'bin-paths': ok('/x\n') });
    expect(await installTool('/c/mise/m', '/c', none.read, go)).toMatchObject({
      ok: false,
      error: { code: 'error_toolchain_not_installed' },
    });
    const refused = miseWith({ latest: ok('1.24.13\n'), install: err('it exited 1') });
    expect(await installTool('/c/mise/m', '/c', refused.read, go)).toMatchObject({
      ok: false,
      error: { code: 'error_toolchain_not_installed' },
    });
    const unread = miseWith({ latest: ok('1.24.13\n'), install: ok('') });
    expect(await installTool('/c/mise/m', '/c', unread.read, go)).toMatchObject({
      ok: false,
      error: { code: 'error_toolchain_not_installed' },
    });
  });
});
