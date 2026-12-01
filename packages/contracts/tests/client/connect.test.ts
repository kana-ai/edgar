import { fromPromise } from '@edgar/core';
import { describe, expect, it } from 'bun:test';
import { ContractBreak, createClient } from '../../src/client/connect';
import type { Refusal } from '../../src/outcome/refusal';

const runId = '0b6f2f63-0f50-4a3c-9a43-4f1d27f6d1a1';

/**
 * Builds a fake fetch that answers one JSON body and records the request it got.
 * @param status The HTTP status.
 * @param body The JSON body.
 * @param seen Collects each request's headers.
 * @returns The fake fetch.
 */
function answering(status: number, body: unknown, seen: Headers[] = []): typeof fetch {
  return Object.assign(
    async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      return Response.json(body, { status });
    },
    { preconnect: fetch.preconnect },
  );
}

/**
 * Runs a call and reports the tag of the contract break it threw.
 * @param call The call.
 * @returns The tag, or what happened instead.
 */
async function breakOf(call: () => Promise<unknown>): Promise<string> {
  const result = await fromPromise(call, (thrown) =>
    thrown instanceof ContractBreak ? thrown._tag : 'another error',
  );
  return result.ok ? 'answered' : result.error;
}

describe('client', () => {
  it('turns an unreachable edgard into the unavailable refusal', async () => {
    const down = Object.assign(
      async () => {
        throw new TypeError('connection refused');
      },
      { preconnect: fetch.preconnect },
    );
    const client = createClient({ origin: 'https://edgar.test', fetch: down });
    const outcome = await client.call('account', {});
    expect(outcome.ok ? 'accepted' : outcome.error.code).toBe('unavailable');
  });

  it('returns a refusal with its code', async () => {
    const client = createClient({
      origin: 'https://edgar.test',
      fetch: answering(409, { ok: false, error: { code: 'stale', message: 'The run changed.' } }),
    });
    const outcome = await client.call('runsCancel', { runId, expectedVersion: 1 });
    expect(outcome.ok ? 'accepted' : outcome.error.code).toBe('stale');
  });

  it('returns an accepted value parsed by the route', async () => {
    const client = createClient({
      origin: 'https://edgar.test',
      fetch: answering(200, { ok: true, value: { runId, version: 2 } }),
    });
    const outcome = await client.call('runsCancel', { runId, expectedVersion: 1 });
    expect(outcome).toEqual({ ok: true, value: { runId, version: 2 } });
  });

  it('throws a contract break when edgard answers outside the contract', async () => {
    const client = createClient({
      origin: 'https://edgar.test',
      fetch: answering(200, { ok: true, value: { runId, version: 'two' } }),
    });
    expect(await breakOf(() => client.call('runsCancel', { runId, expectedVersion: 1 }))).toBe(
      'contract_break',
    );
  });

  it('throws a contract break when a refusal comes with the wrong status', async () => {
    const client = createClient({
      origin: 'https://edgar.test',
      fetch: answering(200, { ok: false, error: { code: 'stale', message: 'The run changed.' } }),
    });
    expect(await breakOf(() => client.call('runsCancel', { runId, expectedVersion: 1 }))).toBe(
      'contract_break',
    );
  });

  it('accepts an internal error that carries an error id', async () => {
    const client = createClient({
      origin: 'https://edgar.test',
      fetch: answering(500, {
        ok: false,
        error: { code: 'unavailable', message: 'Edgar hit an error.', errorId: 'e-1' },
      }),
    });
    const outcome = await client.call('account', {});
    expect(outcome.ok ? 'accepted' : outcome.error.errorId).toBe('e-1');
  });

  it('turns an answer that is not JSON into the unavailable refusal', async () => {
    const html = Object.assign(async () => new Response('<html>502</html>', { status: 502 }), {
      preconnect: fetch.preconnect,
    });
    const client = createClient({ origin: 'https://edgar.test', fetch: html });
    const outcome = await client.call('account', {});
    expect(outcome.ok ? 'accepted' : outcome.error.code).toBe('unavailable');
  });

  it('refuses invalid input before sending anything', async () => {
    const seen: Headers[] = [];
    const client = createClient({ origin: 'https://edgar.test', fetch: answering(200, {}, seen) });
    const outcome = await client.call('memoriesAccept', { memoryId: '..' });
    expect(outcome.ok ? 'accepted' : outcome.error.code).toBe('invalid_input');
    expect(seen).toHaveLength(0);
  });

  it('sends the bearer token', async () => {
    const seen: Headers[] = [];
    const client = createClient({
      origin: 'https://edgar.test',
      token: 'token-1',
      fetch: answering(
        200,
        {
          ok: true,
          value: {
            email: 'a@b.co',
            name: null,
            role: 'viewer',
            waitingOnYou: 0,
            running: 0,
            projects: [],
            screens: [],
          },
        },
        seen,
      ),
    });
    await client.call('account', {});
    expect(seen[0]?.get('authorization')).toBe('Bearer token-1');
  });
});

describe('client.extension', () => {
  it('posts to the mount and answers the value it got', async () => {
    const urls: string[] = [];
    const bodies: string[] = [];
    const fake = Object.assign(
      async (url: string | URL | Request, init?: RequestInit) => {
        urls.push(url instanceof Request ? url.url : url.toString());
        bodies.push(typeof init?.body === 'string' ? init.body : '');
        return Response.json({ ok: true, value: { started: true } });
      },
      { preconnect: fetch.preconnect },
    );
    const client = createClient({ origin: 'https://edgar.test/', fetch: fake });
    const outcome = await client.extension('POST', 'kana', '/notes/n 1/runs', { model: 'fable' });
    expect(outcome).toEqual({ ok: true, value: { started: true } });
    expect(urls).toEqual(['https://edgar.test/v1/x/kana/notes/n%201/runs']);
    expect(bodies).toEqual(['{"model":"fable"}']);
  });

  it.each([
    ['kana', '/../../v1/runs'],
    ['kana', '/notes/./x'],
    ['Kana', '/releases'],
    ['..', '/releases'],
    ['kana', 'releases'],
  ])('sends nothing for %s %s, an address that leaves its mount', async (mountId, path) => {
    const seen: Headers[] = [];
    const client = createClient({ origin: 'https://edgar.test', fetch: answering(200, {}, seen) });
    const outcome = await client.extension('POST', mountId, path, {});
    expect(outcome.ok ? 'sent' : outcome.error.code).toBe('invalid_input');
    expect(seen).toHaveLength(0);
  });

  it('passes a refusal on and breaks on a status outside the contract', async () => {
    const refusal: Refusal = {
      code: 'not_permitted',
      message: 'Admins only.',
      fix: 'Ask an Admin.',
    };
    const refusedClient = createClient({
      origin: 'https://edgar.test',
      fetch: answering(403, { ok: false, error: refusal }),
    });
    expect(await refusedClient.extension('GET', 'kana', '/releases', {})).toEqual({
      ok: false,
      error: refusal,
    });
    const odd = createClient({
      origin: 'https://edgar.test',
      fetch: answering(418, { ok: false, error: refusal }),
    });
    expect(await breakOf(() => odd.extension('GET', 'kana', '/releases', {}))).toBe(
      'contract_break',
    );
  });
});
