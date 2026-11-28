import { describe, expect, test } from 'bun:test';
import { FetchRefused, Secret } from '@edgar/core';
import { graphql, linearEndpoint, maximumBytes } from '../../src/client/graphql';
import { answer, replay } from '../fixtures/replay';

/**
 * Sends one call through a fake fetcher.
 * @param answers The fetcher's answers.
 * @param read Whether the call only reads.
 * @returns The result and what was sent.
 */
async function call(answers: readonly (Response | Error)[], read = true) {
  const fake = replay(answers);
  const result = await graphql(
    {
      operation: 'viewer',
      target: 'ENG-1',
      read,
      fetch: fake.fetch,
      token: new Secret('lin_api_key'),
      query: 'query Viewer($x: Int) { viewer { id } }',
      variables: { x: 1 },
    },
    new AbortController().signal,
  );
  return { result, sent: fake.sent };
}

describe('graphql', () => {
  test('posts the document once to the one endpoint with the raw key, no redirects and a signal', async () => {
    const { result, sent } = await call([answer(200, { data: { viewer: { id: 'u1' } } })]);
    expect(result).toEqual({ ok: true, value: { viewer: { id: 'u1' } } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: linearEndpoint,
      init: { method: 'POST', redirect: 'manual' },
      body: { query: 'query Viewer($x: Int) { viewer { id } }', variables: { x: 1 } },
    });
    expect(sent[0]?.headers.get('authorization')).toBe('lin_api_key');
    expect(sent[0]?.init.signal).toBeInstanceOf(AbortSignal);
    expect(linearEndpoint.startsWith('https://api.linear.app/')).toBe(true);
  });

  test.each([
    [true, 'temporary'],
    [false, 'permanent'],
  ])(
    'maps a lost answer to unavailable, sent without answer, for a read of %p: %s',
    async (read, retry) => {
      const timeout = new DOMException('timed out', 'TimeoutError');
      const { result, sent } = await call([timeout], read);
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'error_linear_unavailable',
          progress: 'sent_without_answer',
          retry,
          target: 'ENG-1',
          cause: timeout,
        },
      });
      expect(sent).toHaveLength(1);
    },
  );

  test.each([
    [true, 'temporary'],
    [false, 'permanent'],
  ] as const)(
    'maps a body read cut off after a 2xx, for %p, to unavailable sent without answer: %s',
    async (how, retry) => {
      const cut = new ReadableStream({
        pull: (controller) => controller.error(new DOMException('timed out', 'TimeoutError')),
      });
      const { result } = await call([new Response(cut, { status: 200 })], how);
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'error_linear_unavailable', progress: 'sent_without_answer', retry },
      });
    },
  );

  test('maps a fetch the host refused to a permanent, unsent refusal', async () => {
    const refused = new FetchRefused(
      'fetch refused: https://example.com is not a declared https host',
    );
    const { result } = await call([refused]);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'error_linear_fetch_refused',
        retry: 'permanent',
        progress: 'not_sent',
        cause: refused,
      },
    });
  });

  test.each([true, false])(
    'maps a redirect to a permanent refusal that names the redirect, for a read of %p, never the key',
    async (read) => {
      const moved = answer(308, null, { location: 'https://linear.example.com/graphql' });
      const { result } = await call([moved], read);
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'error_linear_redirected',
          kind: 'rejected',
          retry: 'permanent',
          progress: 'refused',
        },
      });
      expect(JSON.stringify(result)).not.toContain('lin_api_key');
    },
  );

  test('refuses a body over the size cap', async () => {
    const { result } = await call([new Response('x'.repeat(maximumBytes + 1), { status: 200 })]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_linear_bad_answer', progress: 'bad_answer' },
    });
  });

  test('maps a 200 body that is not JSON to a bad answer', async () => {
    const { result } = await call([new Response('<html>', { status: 200 })]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_linear_bad_answer' } });
  });

  test('maps a gateway page that is not JSON by its status', async () => {
    const { result } = await call([new Response('<html>', { status: 502 })]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_linear_unavailable', retry: 'temporary' },
    });
  });

  test('maps a 200 with neither data nor errors to unexpected', async () => {
    const { result } = await call([answer(200, { data: null })]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_linear_unexpected', retry: 'permanent' },
    });
  });
});
