import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readWorkspaceEnvironment } from '../../src/workspace/environment';

const folders: string[] = [];

afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

describe('readWorkspaceEnvironment', () => {
  test('strips quotes, reads export lines, skips comments, and lets the process win', async () => {
    const root = await mkdtemp(join(tmpdir(), 'edgar-environment-test-'));
    folders.push(root);
    await Bun.write(join(root, '.env'), 'A="x y"\nexport B=2 # note\n# C=3\nD=file\n');
    expect(await readWorkspaceEnvironment(root, { D: 'process' })).toEqual({
      A: 'x y',
      B: '2',
      D: 'process',
    });
  });

  test('works without a .env', async () => {
    const root = await mkdtemp(join(tmpdir(), 'edgar-environment-test-'));
    folders.push(root);
    expect(await readWorkspaceEnvironment(root, { A: '1' })).toEqual({ A: '1' });
  });
});
