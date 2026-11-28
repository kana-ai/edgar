import { describe, expect, test } from 'bun:test';
import { ok, type Problem, type Result } from '@edgar/core';
import { inspect } from 'node:util';
import { credentialStore } from '../../src/proxy/credentials';

const sentinel = 'sentinel-credential-7f3a9c';

/**
 * Builds a loader that counts its loads.
 * @returns The loader and the hosts it loaded.
 */
function counting(): {
  readonly load: (host: string) => Promise<Result<string, Problem>>;
  readonly loads: string[];
} {
  const loads: string[] = [];
  return {
    load: (host) => {
      loads.push(host);
      return Promise.resolve(ok(`${sentinel}-${loads.length}`));
    },
    loads,
  };
}

/**
 * Builds an upstream that answers with the given statuses in turn.
 * @param statuses The statuses.
 * @returns The sender and the credentials it saw.
 */
function upstream(statuses: readonly number[]): {
  readonly send: (credential: string) => Promise<Response>;
  readonly seen: string[];
} {
  const seen: string[] = [];
  return {
    send: (credential) => {
      seen.push(credential);
      return Promise.resolve(new Response(null, { status: statuses[seen.length - 1] ?? 500 }));
    },
    seen,
  };
}

describe('credentialStore', () => {
  test('refuses to serialize or print its credentials', async () => {
    const store = credentialStore(counting().load);
    await store.use('api.anthropic.com', upstream([200]).send);
    const printed = [JSON.stringify({ store }), inspect(store), Bun.inspect(store)];
    expect(printed.map((text) => text.includes(sentinel))).toEqual([false, false, false]);
    expect(printed[0]).toBe('{"store":"[secret]"}');
  });

  test('loads a host once and reuses it', async () => {
    const loader = counting();
    const store = credentialStore(loader.load);
    await store.use('api.openai.com', upstream([200]).send);
    await store.use('api.openai.com', upstream([200]).send);
    expect(loader.loads).toEqual(['api.openai.com']);
  });

  test('a 401 evicts the credential and retries once with a fresh one', async () => {
    const loader = counting();
    const store = credentialStore(loader.load);
    const answers = upstream([401, 401, 200]);
    const result = await store.use('api.anthropic.com', answers.send);
    expect(result).toMatchObject({ ok: true, value: { status: 401 } });
    expect(answers.seen).toEqual([`${sentinel}-1`, `${sentinel}-2`]);
  });

  test('a 403 never retries', async () => {
    const answers = upstream([403, 200]);
    const result = await credentialStore(counting().load).use('api.anthropic.com', answers.send);
    expect(result).toMatchObject({ ok: true, value: { status: 403 } });
    expect(answers.seen).toHaveLength(1);
  });

  test('a request that never got an answer is one typed failure', async () => {
    const store = credentialStore(counting().load);
    expect(
      await store.use('api.anthropic.com', () => Promise.reject(new TypeError('fetch failed'))),
    ).toMatchObject({
      ok: false,
      error: { code: 'error_upstream_unreachable' },
    });
  });

  test('a store value is a sentinel the redactor can find', async () => {
    const store = credentialStore(counting().load);
    await store.use('api.anthropic.com', upstream([200]).send);
    expect(store.secrets()).toEqual([`${sentinel}-1`]);
  });
});
