import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spillLimit, spillOutput } from '../../src/transcript/spill';

const folder = await mkdtemp(join(tmpdir(), 'edgar-spill-'));

afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('spillOutput', () => {
  test('keeps an output at the limit inline', async () => {
    const output = 'x'.repeat(spillLimit);
    expect(await spillOutput(folder, output)).toEqual({ ok: true, value: { inline: output } });
  });

  test('spills an output over the limit to a content-addressed file', async () => {
    const output = 'y'.repeat(spillLimit + 1);
    const sha256 = new Bun.CryptoHasher('sha256').update(output).digest('hex');
    const first = await spillOutput(folder, output);
    const second = await spillOutput(folder, output);
    expect(first).toMatchObject({
      ok: true,
      value: { spilled: { path: `artifacts/${sha256}`, bytes: spillLimit + 1 } },
    });
    expect(second).toEqual(first);
    expect(await readFile(join(folder, 'artifacts', sha256), 'utf8')).toBe(output);
  });

  test('a folder it cannot write is one typed failure', async () => {
    expect(
      await spillOutput('/proc/edgar-no-such-folder', 'z'.repeat(spillLimit + 1)),
    ).toMatchObject({
      ok: false,
      error: { code: 'error_spill_failed' },
    });
  });
});
