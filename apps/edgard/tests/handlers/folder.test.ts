import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRunFile, shown } from '../../src/handlers/folder';

const root = await mkdtemp(join(tmpdir(), 'edgar-runs-'));
const outside = await mkdtemp(join(tmpdir(), 'edgar-outside-'));
const run = '0195f0a0-0000-7000-8000-0000000000a1';
const folder = join(root, run);
await mkdir(join(folder, 'artifacts'), { recursive: true });
await writeFile(join(folder, 'artifacts', 'long'), 'x'.repeat(100));
await writeFile(join(outside, 'secret'), 'not yours');
await symlink(join(outside, 'secret'), join(folder, 'artifacts', 'escape'));
const files = { runsRoot: root };

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('readRunFile', () => {
  test('reads the start of a file in the run folder and says it goes on', async () => {
    expect(await readRunFile(files, run, 'artifacts/long', 10)).toEqual({
      ok: true,
      value: { text: 'x'.repeat(10), truncated: true },
    });
  });

  test('answers undefined for a file or run folder that does not exist', async () => {
    const missing = '0195f0a0-0000-7000-8000-0000000000ff';
    expect([
      await readRunFile(files, run, 'artifacts/none', 10),
      await readRunFile(files, missing, 'checks.json', 10),
    ]).toEqual([
      { ok: true, value: undefined },
      { ok: true, value: undefined },
    ]);
  });

  test.each([
    ['a path that climbs out', '../../etc/passwd'],
    ['an absolute path', '/etc/passwd'],
    ['a link that leads out', 'artifacts/escape'],
  ])('refuses %s', async (_case, path) => {
    expect(await readRunFile(files, run, path, 100)).toMatchObject({
      ok: false,
      error: { code: 'error_path_outside' },
    });
  });

  test('refuses on a server with no runs folder', async () => {
    expect(await readRunFile({}, run, 'checks.json', 10)).toMatchObject({
      ok: false,
      error: { code: 'error_runs_root_unset' },
    });
  });
});

describe('shown', () => {
  test('redacts key shapes and marks a cut', () => {
    const key = `ghp_${'a'.repeat(36)}`;
    expect([shown(`token ${key}`, 100), shown('y'.repeat(50), 20)]).toEqual([
      { text: 'token [redacted]', truncated: false },
      { text: `${'y'.repeat(14)}\n[cut]`, truncated: true },
    ]);
  });
});
