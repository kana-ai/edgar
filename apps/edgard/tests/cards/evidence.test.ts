import { afterAll, describe, expect, test } from 'bun:test';
import { err, ok, problem, runId } from '@edgar/core';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { imageKindOf, keepOf, type PublicImage, type RecordImages } from '../../src/cards/evidence';
import { errors } from '../../src/error';

const root = await mkdtemp(join(tmpdir(), 'edgar-evidence-'));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const run = runId.parse('01900000-0000-7000-8000-000000000002');
const context = { runId: run, step: 'evidence' };
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56]);
const shot = { name: 'desktop.png', contents: png };

/**
 * Builds a recorder that remembers what it was asked to record.
 * @returns The recorder and what it recorded.
 */
function recorder(): { record: RecordImages; seen: { folder: string; images: PublicImage[] }[] } {
  const seen: { folder: string; images: PublicImage[] }[] = [];
  return {
    seen,
    record: async (_run, folder, images) => {
      seen.push({ folder, images: [...images] });
      return ok(undefined);
    },
  };
}

describe('imageKindOf', () => {
  test('tells png, jpeg and webp by their bytes, and nothing else', () => {
    expect([png, jpeg, webp].map(imageKindOf)).toEqual(['png', 'jpg', 'webp']);
    const html = new TextEncoder().encode('<svg onload="alert(1)">');
    expect(
      [html, new Uint8Array([0x89, 0x50, 0x4e, 0x47]), new Uint8Array()].map(imageKindOf),
    ).toEqual([undefined, undefined, undefined]);
  });
});

describe('keepOf', () => {
  test("writes a provider's files to its own folder in the run's folder, replacing an earlier try", async () => {
    const runsRoot = join(root, 'runs');
    const folder = join(runsRoot, run, 'evidence', 'screens');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'stale.png'), 'old');
    const kept = await keepOf(runsRoot, recorder().record)(context, 'screens', [shot]);
    expect(kept.ok).toBe(true);
    expect(await readdir(folder)).toEqual(['desktop.png']);
    expect(new Uint8Array(await readFile(join(folder, 'desktop.png')))).toEqual(shot.contents);
  });

  test('gives each image a random public name with the extension its bytes show, whatever its file name, and any other file none', async () => {
    const { record, seen } = recorder();
    const files = [
      { name: 'phone.bin', contents: jpeg },
      shot,
      { name: 'fake.png', contents: new TextEncoder().encode('<html>') },
      { name: 'notes.txt', contents: new TextEncoder().encode('checked by hand') },
    ];
    const kept = await keepOf(join(root, 'named'), record)(context, 'screens', files);
    const names = kept.ok ? kept.value : {};
    expect(Object.keys(names)).toEqual(['phone.bin', 'desktop.png']);
    expect(names['phone.bin']).toMatch(/^[0-9a-f]{32}\.jpg$/);
    expect(names['desktop.png']).toMatch(/^[0-9a-f]{32}\.png$/);
    expect(seen).toMatchObject([
      {
        folder: 'evidence/screens',
        images: [{ file: 'phone.bin' }, { file: 'desktop.png', bytes: png.byteLength }],
      },
    ]);
    const again = await keepOf(join(root, 'named'), record)(context, 'screens', [shot]);
    expect(again.ok ? again.value['desktop.png'] : undefined).not.toBe(names['desktop.png']);
  });

  test('keeps the files taken again at a head beside the first ones, which stay', async () => {
    const runsRoot = join(root, 'again');
    const { record, seen } = recorder();
    const taken = 'c'.repeat(40);
    await keepOf(runsRoot, record)(context, 'screens', [shot]);
    await keepOf(runsRoot, record)(context, 'screens', [{ ...shot, name: 'stale.png' }], taken);
    const again = await keepOf(runsRoot, record)(context, 'screens', [shot], taken);
    expect(again.ok).toBe(true);
    const folder = join(runsRoot, run, 'evidence', 'screens');
    expect((await readdir(folder)).toSorted()).toEqual([taken, 'desktop.png']);
    expect(await readdir(join(folder, taken))).toEqual(['desktop.png']);
    expect(seen.map((entry) => entry.folder)).toEqual([
      'evidence/screens',
      `evidence/screens/${taken}`,
      `evidence/screens/${taken}`,
    ]);
  });

  test('records no image for a provider with none, so an earlier try leaves no public name', async () => {
    const { record, seen } = recorder();
    const kept = await keepOf(join(root, 'plain'), record)(context, 'notes', []);
    expect(kept).toEqual(ok({}));
    expect(seen).toEqual([{ folder: 'evidence/notes', images: [] }]);
  });

  test('returns the failure when the public names cannot be recorded', async () => {
    const down = problem(errors, 'error_evidence_unwritable', {
      mount: 'screens',
      run,
      reason: 'down',
    });
    const kept = await keepOf(join(root, 'unrecorded'), async () => err(down))(context, 'screens', [
      shot,
    ]);
    expect(kept.ok ? undefined : kept.error.code).toBe('error_evidence_unwritable');
  });

  test('refuses a file name that leaves its folder, writing nothing', async () => {
    const runsRoot = join(root, 'refused');
    const { record, seen } = recorder();
    const kept = await keepOf(runsRoot, record)(context, 'screens', [
      { ...shot, name: '../out.png' },
    ]);
    expect(kept.ok ? undefined : kept.error.code).toBe('error_evidence_unwritable');
    expect(await readdir(root)).not.toContain('refused');
    expect(seen).toEqual([]);
  });

  test('says so when the runs folder cannot be written', async () => {
    const runsRoot = join(root, 'blocked');
    await writeFile(runsRoot, 'a file where the runs folder should be');
    const kept = await keepOf(runsRoot, recorder().record)(context, 'screens', [shot]);
    expect(kept.ok ? undefined : kept.error.code).toBe('error_evidence_unwritable');
  });
});
