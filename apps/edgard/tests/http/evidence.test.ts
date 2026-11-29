import { afterAll, describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publicImages, type PublicFile } from '../../src/http/evidence';
import { createLimiter } from '../../src/http/rate';

const runsRoot = await mkdtemp(join(tmpdir(), 'edgar-pub-'));
const outside = await mkdtemp(join(tmpdir(), 'edgar-pub-outside-'));

afterAll(async () => {
  await rm(runsRoot, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

const run = '01900000-0000-7000-8000-000000000003';
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const folder = join(runsRoot, run, 'evidence', 'screens');
await mkdir(folder, { recursive: true });
await writeFile(join(folder, 'desktop.png'), png);
await writeFile(join(folder, 'page.png'), '<html><script>alert(1)</script></html>');
await writeFile(join(outside, 'secret.png'), png);
await symlink(join(outside, 'secret.png'), join(folder, 'escape.png'));

const shown = `${'a'.repeat(32)}.png`;
const table = new Map<string, PublicFile>([
  [shown, { run, path: 'evidence/screens/desktop.png' }],
  [`${'b'.repeat(32)}.png`, { run, path: 'evidence/screens/page.png' }],
  [`${'c'.repeat(32)}.jpg`, { run, path: 'evidence/screens/desktop.png' }],
  [`${'d'.repeat(32)}.png`, { run, path: 'evidence/screens/escape.png' }],
  [`${'e'.repeat(32)}.png`, { run, path: '../../outside.png' }],
]);

/**
 * Builds the route over the fake table, counting the names it looked up.
 * @param limit The requests one address may make in a minute.
 * @returns The route and the names looked up.
 */
function route(limit = 100) {
  const asked: string[] = [];
  const serve = publicImages({
    files: { runsRoot },
    find: async (name) => {
      asked.push(name);
      return ok(table.get(name));
    },
    limiter: createLimiter({ limit, windowMs: 60_000, now: () => 0 }),
  });
  const get = (path: string, address = '192.0.2.1') =>
    serve(new Request(`https://edgar.example.com${path}`), address);
  return { get, asked };
}

describe('publicImages', () => {
  test('serves a kept image by its public name, with its type, a long immutable cache and nosniff', async () => {
    const answer = await route().get(`/pub/${shown}`);
    expect(answer.status).toBe(200);
    expect(new Uint8Array(await answer.arrayBuffer())).toEqual(png);
    expect(answer.headers.get('content-type')).toBe('image/png');
    expect(answer.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
    expect(answer.headers.get('set-cookie')).toBeNull();
  });

  test('answers 404 for a name no image has, without reading a file', async () => {
    const { get, asked } = route();
    const answer = await get(`/pub/${'f'.repeat(32)}.png`);
    expect(answer.status).toBe(404);
    expect(await answer.json()).toEqual({ code: 'error_route_not_found' });
    expect(asked).toEqual([`${'f'.repeat(32)}.png`]);
  });

  test('answers 404 for a path that is not a public name, never looking it up', async () => {
    const { get, asked } = route();
    for (const path of [
      '/pub/',
      '/pub/desktop.png',
      `/pub/${'A'.repeat(32)}.png`,
      `/pub/${'a'.repeat(33)}.png`,
      `/pub/${'a'.repeat(32)}.svg`,
      `/pub/${'a'.repeat(32)}.png/`,
      `/pub/%2e%2e%2f${'a'.repeat(32)}.png`,
      `/pub/..%2F..%2F${run}%2Fevidence%2Fscreens%2Fdesktop.png`,
      '/pub/../../etc/passwd',
    ])
      expect((await get(path)).status).toBe(404);
    expect(asked).toEqual([]);
  });

  test('answers 404 for a recorded name whose file leaves the run folder', async () => {
    const { get } = route();
    expect((await get(`/pub/${'d'.repeat(32)}.png`)).status).toBe(404);
    expect((await get(`/pub/${'e'.repeat(32)}.png`)).status).toBe(404);
  });

  test('never serves a file whose bytes are not the kind its name says', async () => {
    const { get } = route();
    expect((await get(`/pub/${'b'.repeat(32)}.png`)).status).toBe(404);
    expect((await get(`/pub/${'c'.repeat(32)}.jpg`)).status).toBe(404);
  });

  test('refuses an address over its limit, and still serves another', async () => {
    const { get } = route(1);
    expect((await get(`/pub/${shown}`)).status).toBe(200);
    const refused = await get(`/pub/${shown}`);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
    expect((await get(`/pub/${shown}`, '192.0.2.2')).status).toBe(200);
  });

  test('answers 404 when the server has no runs folder', async () => {
    const serve = publicImages({
      files: {},
      find: async (name) => ok(table.get(name)),
      limiter: createLimiter({ limit: 10, windowMs: 60_000 }),
    });
    const answer = await serve(new Request(`https://edgar.example.com/pub/${shown}`), '192.0.2.1');
    expect(answer.status).toBe(404);
  });
});
