import { afterAll, describe, expect, test } from 'bun:test';
import { runId } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keepOf, recordOf } from '../../src/cards/evidence';
import { findOf, publicImages } from '../../src/http/evidence';
import { createLimiter } from '../../src/http/rate';
import { seedProject, seedRun } from '../handlers/seed';

const fresh = await freshDatabase();
const database = fresh.database;
const runsRoot = await mkdtemp(join(tmpdir(), 'edgar-evidence-'));

afterAll(async () => {
  await rm(runsRoot, { recursive: true, force: true });
  await fresh.drop();
});

const project = await seedProject(database, 'web');
const run = runId.parse(await seedRun(database, project));
const retried = runId.parse(await seedRun(database, project));
const context = { runId: run, step: 'evidence' };
const retry = { runId: retried, step: 'evidence' };
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
const notes = { name: 'notes.txt', contents: new TextEncoder().encode('checked by hand') };
const keep = keepOf(runsRoot, recordOf(database));
const find = findOf(database);
const serve = publicImages({
  files: { runsRoot },
  find,
  limiter: createLimiter({ limit: 100, windowMs: 60_000 }),
});

/**
 * Lists the run's artifacts with their public names.
 * @returns The rows by path.
 */
async function artifacts() {
  return database
    .selectFrom('artifacts')
    .select(['path', 'kind', 'public_name', 'bytes'])
    .where('run_id', '=', run)
    .orderBy('path')
    .execute();
}

describe('the public names of kept images', () => {
  test('a kept image gets a public name the route serves, and a file that is no image gets none', async () => {
    const kept = await keep(context, 'screens', [{ name: 'desktop.png', contents: png }, notes]);
    const name = kept.ok ? kept.value['desktop.png'] : undefined;
    expect(kept.ok ? Object.keys(kept.value) : []).toEqual(['desktop.png']);
    expect(await artifacts()).toEqual([
      { path: 'evidence/screens/desktop.png', kind: 'file', public_name: name ?? '', bytes: 9 },
    ]);
    expect(await find(name ?? '')).toEqual({
      ok: true,
      value: { run, path: 'evidence/screens/desktop.png' },
    });
    const answer = await serve(new Request(`https://edgar.example.com/pub/${name}`), '192.0.2.1');
    expect(answer.status).toBe(200);
    expect(new Uint8Array(await answer.arrayBuffer())).toEqual(png);
  });

  test("a later try replaces the mount's names, so an earlier name is no longer served, and leaves other mounts alone", async () => {
    const other = await keep(retry, 'phones', [{ name: 'phone.png', contents: png }]);
    const first = await keep(retry, 'screens', [{ name: 'desktop.png', contents: png }]);
    const earlier = first.ok ? first.value['desktop.png'] : undefined;
    const again = await keep(retry, 'screens', [notes]);
    expect(again).toEqual({ ok: true, value: {} });
    expect(await find(earlier ?? '')).toEqual({ ok: true, value: undefined });
    const shown = other.ok ? other.value['phone.png'] : undefined;
    expect(await find(shown ?? '')).toEqual({
      ok: true,
      value: { run: retried, path: 'evidence/phones/phone.png' },
    });
    const answer = await serve(
      new Request(`https://edgar.example.com/pub/${earlier}`),
      '192.0.2.1',
    );
    expect(answer.status).toBe(404);
  });
});
