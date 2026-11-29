import { afterAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { startServer, startSocket } from '../../src/http/server';

const server = startServer({
  hostname: '127.0.0.1',
  port: 0,
  checks: () => Promise.resolve([]),
  fatal: () => {},
});

const seen: string[] = [];
const fatals: unknown[] = [];
const serving = startServer({
  hostname: '127.0.0.1',
  port: 0,
  checks: () => Promise.resolve([]),
  fatal: (thrown) => {
    fatals.push(thrown);
  },
  api: async (request, address) => {
    if (new URL(request.url).pathname === '/v1/boom') throw new Error('secret stack detail');
    seen.push(`api ${new URL(request.url).pathname} ${address}`);
    return Response.json({ ok: true });
  },
  mcp: async (request) => {
    seen.push(`mcp ${request.method}`);
    return Response.json({ ok: true });
  },
  pub: async (request, address) => {
    seen.push(`pub ${new URL(request.url).pathname} ${address}`);
    return new Response('image');
  },
});

afterAll(async () => {
  await server.stop(true);
  await serving.stop(true);
});

describe('startServer', () => {
  test('serves /health and answers anything else with a JSON 404', async () => {
    expect((await fetch(new URL('/health', server.url))).status).toBe(200);
    const missing = await fetch(new URL('/nothing', server.url));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ code: 'error_route_not_found' });
  });

  test('answers /v1 and /mcp with an unavailable outcome when this process does not serve them', async () => {
    const api = await fetch(new URL('/v1/runs', server.url));
    expect(api.status).toBe(503);
    expect(await api.json()).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect((await fetch(new URL('/mcp', server.url), { method: 'POST' })).status).toBe(503);
  });

  test('answers a request that throws with a bare 500 and hands the throw to fatal', async () => {
    const answer = await fetch(new URL('/v1/boom', serving.url));
    expect(answer.status).toBe(500);
    expect(await answer.text()).not.toContain('secret stack detail');
    expect(fatals).toHaveLength(1);
  });

  test('hands GET /pub/ to the public images with the client address, and nothing else under it', async () => {
    seen.length = 0;
    expect((await fetch(new URL('/pub/a.png', serving.url))).status).toBe(200);
    expect((await fetch(new URL('/pub/a.png', serving.url), { method: 'POST' })).status).toBe(404);
    expect((await fetch(new URL('/pub/a.png', server.url))).status).toBe(404);
    expect(seen).toEqual(['pub /pub/a.png 127.0.0.1']);
    seen.length = 0;
  });

  test('hands /v1 requests to the API with the client address, and /mcp to the tools', async () => {
    await fetch(new URL('/v1/runs', serving.url));
    await fetch(new URL('/mcp', serving.url), { method: 'POST', body: '{}' });
    expect(seen).toEqual(['api /v1/runs 127.0.0.1', 'mcp POST']);
  });

  test('opens the local socket in a new 0700 folder, 0600 itself', async () => {
    const folder = mkdtempSync('/tmp/edgar-');
    const path = join(folder, 'run', 'edgard.sock');
    const addresses: string[] = [];
    const opened = startSocket({
      path,
      api: async (_request, address) => {
        addresses.push(address);
        return Response.json({ ok: true, value: 'local' });
      },
      mcp: async () => Response.json({ ok: true }),
      fatal: () => {
        addresses.push('fatal');
      },
    });
    try {
      expect(opened.ok).toBe(true);
      expect(statSync(join(folder, 'run')).mode & 0o777).toBe(0o700);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      const answer = await fetch('http://localhost/v1/account', { unix: path });
      expect(await answer.json()).toEqual({ ok: true, value: 'local' });
      expect(addresses).toEqual(['local']);
    } finally {
      if (opened.ok) await opened.value.stop(true);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test('refuses a socket whose folder cannot be made, as a value', () => {
    const folder = mkdtempSync('/tmp/edgar-');
    const blocker = join(folder, 'file');
    writeFileSync(blocker, '');
    const opened = startSocket({
      path: join(blocker, 'edgard.sock'),
      api: async () => Response.json({}),
      mcp: async () => Response.json({}),
      fatal: () => {},
    });
    rmSync(folder, { recursive: true, force: true });
    expect(opened).toMatchObject({ ok: false, error: { code: 'error_socket_unavailable' } });
  });

  test('replaces a stale socket, and refuses a plain file at the path without deleting it', () => {
    const folder = mkdtempSync('/tmp/edgar-');
    const path = join(folder, 'edgard.sock');
    const endpoints = {
      api: async () => Response.json({}),
      mcp: async () => Response.json({}),
      fatal: () => {},
    };
    const first = startSocket({ path, ...endpoints });
    const second = startSocket({ path, ...endpoints });
    const file = join(folder, 'edgar.toml');
    writeFileSync(file, 'keep me');
    const onFile = startSocket({ path: file, ...endpoints });
    try {
      expect([first.ok, second.ok]).toEqual([true, true]);
      expect(onFile).toMatchObject({ ok: false, error: { code: 'error_socket_unavailable' } });
      expect(existsSync(file)).toBe(true);
    } finally {
      for (const opened of [first, second]) if (opened.ok) void opened.value.stop(true);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test('refuses an existing folder others can enter, and leaves its mode alone', () => {
    const folder = mkdtempSync('/tmp/edgar-');
    const open = join(folder, 'open');
    mkdirSync(open);
    chmodSync(open, 0o755);
    const opened = startSocket({
      path: join(open, 'edgard.sock'),
      api: async () => Response.json({}),
      mcp: async () => Response.json({}),
      fatal: () => {},
    });
    const mode = statSync(open).mode & 0o777;
    rmSync(folder, { recursive: true, force: true });
    expect(opened).toMatchObject({ ok: false, error: { code: 'error_socket_unavailable' } });
    expect(mode).toBe(0o755);
  });
});
