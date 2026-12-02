import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { get, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { served } from '../../src/program/server.ts';

let top = '';
let site: { readonly server: Server; readonly address: string };

beforeAll(async () => {
  top = await mkdtemp(join(tmpdir(), 'screenshots-server-'));
  await mkdir(join(top, 'web/about'), { recursive: true });
  await mkdir(join(top, 'web/.git'), { recursive: true });
  await writeFile(join(top, 'secret.html'), 'outside');
  await writeFile(join(top, 'web/index.html'), 'home');
  await writeFile(join(top, 'web/team.html'), 'team');
  await writeFile(join(top, 'web/about/index.html'), 'about');
  await writeFile(join(top, 'web/a b.css'), 'a{}');
  await writeFile(join(top, 'web/.git/config.html'), 'hidden');
  await symlink(join(top, 'secret.html'), join(top, 'web/link.html'));
  site = await served(join(top, 'web'), false);
});
afterAll(async () => {
  site.server.close();
  await rm(top, { recursive: true, force: true });
});

/**
 * Asks the server for a path.
 * @param path The path.
 * @returns The status, the type and the body.
 */
async function ask(path: string): Promise<readonly [number, string | null, string]> {
  const answer = await fetch(`${site.address}${path}`, { redirect: 'manual' });
  return [answer.status, answer.headers.get('content-type'), await answer.text()];
}

/**
 * Asks the server for a path exactly as it is written, which fetch would tidy.
 * @param path The path.
 * @returns The answer.
 */
function raw(path: string): Promise<IncomingMessage> {
  const { hostname, port } = new URL(site.address);
  return new Promise((resolve, reject) => {
    get({ hostname, port, path }, (response) => {
      response.resume();
      resolve(response);
    }).once('error', reject);
  });
}

describe('served', () => {
  test('serves files with their type, from the loopback alone', async () => {
    expect(site.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await ask('/')).toEqual([200, 'text/html; charset=utf-8', 'home']);
    expect(await ask('/a%20b.css?v=1')).toEqual([200, 'text/css; charset=utf-8', 'a{}']);
  });

  test('serves a folder by its index page and a page by its name alone', async () => {
    expect(await ask('/about/')).toEqual([200, 'text/html; charset=utf-8', 'about']);
    expect((await ask('/team'))[2]).toBe('team');
  });

  test('answers 404 for what is not there', async () => {
    expect((await ask('/nothing.html'))[0]).toBe(404);
    expect((await ask('/team/7'))[0]).toBe(404);
  });

  test('serves nothing outside its folder, hidden, behind a link or badly named', async () => {
    expect((await ask('/link.html'))[0]).toBe(404);
    expect((await ask('/..%2fsecret.html'))[0]).toBe(404);
    expect((await ask('/.git/config.html'))[0]).toBe(404);
    expect((await ask('/%E0%A4%A'))[0]).toBe(404);
    expect((await ask('/a%00b'))[0]).toBe(404);
  });

  test('sends a folder to its own address, so its relative links work, and never to another site', async () => {
    for (const path of ['/about', '//about', '/about?x=1']) {
      const response = await raw(path);
      expect(response.statusCode).toBe(301);
      const asked = `${site.address}${path}`;
      const { host, pathname } = new URL(response.headers.location ?? '', asked);
      expect([host, pathname.replace('//', '/')]).toEqual([new URL(site.address).host, '/about/']);
    }
  });

  test('answers every address with the one page of a single-page site, but never a missing file', async () => {
    const single = await served(join(top, 'web'), true);
    for (const [path, status, body] of [
      ['/team/7', 200, 'home'],
      ['/team', 200, 'team'],
      ['/gone.css', 404, 'not found'],
      ['/.git/config', 404, 'not found'],
    ] as const) {
      const given = await fetch(`${single.address}${path}`);
      expect([given.status, await given.text()]).toEqual([status, body]);
    }
    single.server.close();
  });
});
