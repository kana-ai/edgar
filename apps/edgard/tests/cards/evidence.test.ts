import { afterAll, describe, expect, test } from 'bun:test';
import { runId } from '@edgar/core';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keepOf } from '../../src/cards/evidence';

const root = await mkdtemp(join(tmpdir(), 'edgar-evidence-'));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const run = runId.parse('01900000-0000-7000-8000-000000000002');
const context = { runId: run, step: 'evidence' };
const shot = { name: 'desktop.png', contents: new Uint8Array([137, 80, 78, 71]) };

describe('keepOf', () => {
  test("writes a provider's files to its own folder in the run's folder, replacing an earlier try", async () => {
    const runsRoot = join(root, 'runs');
    const folder = join(runsRoot, run, 'evidence', 'screens');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'stale.png'), 'old');
    const kept = await keepOf(runsRoot)(context, 'screens', [shot]);
    expect(kept.ok).toBe(true);
    expect(await readdir(folder)).toEqual(['desktop.png']);
    expect(new Uint8Array(await readFile(join(folder, 'desktop.png')))).toEqual(shot.contents);
  });

  test('refuses a file name that leaves its folder, writing nothing', async () => {
    const runsRoot = join(root, 'refused');
    const kept = await keepOf(runsRoot)(context, 'screens', [{ ...shot, name: '../out.png' }]);
    expect(kept.ok ? undefined : kept.error.code).toBe('error_evidence_unwritable');
    expect(await readdir(root)).not.toContain('refused');
  });

  test('says so when the runs folder cannot be written', async () => {
    const runsRoot = join(root, 'blocked');
    await writeFile(runsRoot, 'a file where the runs folder should be');
    const kept = await keepOf(runsRoot)(context, 'screens', [shot]);
    expect(kept.ok ? undefined : kept.error.code).toBe('error_evidence_unwritable');
  });
});
