import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findPreset } from '../../src/presets/registry';

const folders: string[] = [];

afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

describe('findPreset', () => {
  test('finds a built-in preset and names the known ones for an unknown name', async () => {
    expect(await findPreset('starter')).toMatchObject({
      ok: true,
      value: { workspace: 'starter' },
    });
    expect(await findPreset('nope')).toMatchObject({
      ok: false,
      error: [{ code: 'error_preset_unknown' }],
    });
  });

  test('reads a preset file, and reports one that is missing', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'edgar-preset-'));
    folders.push(folder);
    const path = join(folder, 'team.toml');
    await Bun.write(
      path,
      '[workspace]\nname = "team"\nextensions = ["github"]\n\n[[projects]]\nname = "api"\nrepositories = ["https://github.com/example/api"]\n',
    );
    expect(await findPreset(path)).toMatchObject({
      ok: true,
      value: { workspace: 'team', projects: [{ name: 'api' }], extensions: [{ call: 'github()' }] },
    });
    expect(await findPreset(join(folder, 'missing.toml'))).toMatchObject({
      ok: false,
      error: [{ code: 'error_preset_unreadable' }],
    });
  });
});
