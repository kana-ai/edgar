import { describe, expect, test } from 'bun:test';
import {
  FetchRefused,
  guardedFetch,
  guardedSocket,
  type Fetcher,
  type SocketOpener,
} from '../../src/index';

/**
 * Builds a fetcher that records each call and answers 204.
 * @returns The fetcher and its call record.
 */
function recorder(): { readonly fetch: Fetcher; readonly calls: [string, RequestInit][] } {
  const calls: [string, RequestInit][] = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push([url, init]);
      return new Response(null, { status: 204 });
    },
  };
}

/**
 * Tells what a rejected fetch was refused with.
 * @param attempt The fetch.
 * @returns The tag of the refusal, or 'answered'.
 */
async function outcome(attempt: Promise<Response>): Promise<string> {
  return attempt.then(
    () => 'answered',
    (thrown: unknown) => (thrown instanceof FetchRefused ? thrown._tag : 'another error'),
  );
}

describe('guardedFetch', () => {
  test('passes an https URL on a declared host, with redirects returned, never followed', async () => {
    const record = recorder();
    const fetch = guardedFetch(['api.example.com'], record.fetch);
    const response = await fetch('https://api.example.com/v1/items?page=2', { method: 'GET' });
    expect(response.status).toBe(204);
    expect(record.calls).toEqual([
      ['https://api.example.com/v1/items?page=2', { method: 'GET', redirect: 'manual' }],
    ]);
  });

  test.each([
    'http://api.example.com/v1',
    'https://other.example.com/v1',
    'https://api.example.com.evil.test/v1',
    'https://api.example.com:8443/v1',
    'not a url',
  ])('refuses %s and never calls the host fetcher', async (url) => {
    const record = recorder();
    const fetch = guardedFetch(['api.example.com'], record.fetch);
    expect(await outcome(fetch(url, {}))).toBe('fetch_refused');
    expect(record.calls).toEqual([]);
  });

  test("keeps a caller's redirect: 'error'", async () => {
    const record = recorder();
    await guardedFetch(['api.example.com'], record.fetch)('https://api.example.com/x', {
      redirect: 'error',
    });
    expect(record.calls[0]?.[1]).toEqual({ redirect: 'error' });
  });
});

describe('wildcard hosts', () => {
  test.each([
    ['https://wss-primary.slack.com/x', 'answered'],
    ['https://slack.com/api/chat.postMessage', 'answered'],
    ['https://a.b.slack.com/x', 'fetch_refused'],
    ['https://evil.com/x', 'fetch_refused'],
    ['https://slack.com.evil.com/x', 'fetch_refused'],
    ['https://wss.slack.com:8443/x', 'fetch_refused'],
  ])('lets *.slack.com and slack.com fetch %s: %s', async (url, expected) => {
    const record = recorder();
    const fetch = guardedFetch(['slack.com', '*.slack.com'], record.fetch);
    expect(await outcome(fetch(url, {}))).toBe(expected);
  });
});

describe('guardedSocket', () => {
  const handlers = { message: () => undefined, close: () => undefined };

  /**
   * Builds an opener that records each URL it opens.
   * @returns The opener and the URLs it opened.
   */
  function opener(): { readonly open: SocketOpener; readonly opened: string[] } {
    const opened: string[] = [];
    return {
      opened,
      open: (url) => {
        opened.push(url);
        return { send: () => undefined, close: () => undefined };
      },
    };
  }

  test('opens wss on one label under a wildcard host', () => {
    const { open, opened } = opener();
    const result = guardedSocket(
      'slack',
      ['*.slack.com'],
      open,
    )('wss://wss-primary.slack.com/link/?ticket=t', handlers);
    expect(result.ok).toBe(true);
    expect(opened).toEqual(['wss://wss-primary.slack.com/link/?ticket=t']);
  });

  test.each([
    'wss://slack.com/link',
    'wss://evil.com/link',
    'ws://wss-primary.slack.com/link',
    'https://wss-primary.slack.com/link',
    'wss://10.0.0.1/link',
    'not a url',
  ])('refuses %s without opening anything', (url) => {
    const { open, opened } = opener();
    const result = guardedSocket('slack', ['*.slack.com'], open)(url, handlers);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_extension_socket_refused' } });
    expect(opened).toEqual([]);
  });

  test('says the host has no websocket, or that opening one threw', () => {
    const none = guardedSocket('slack', ['*.slack.com'], undefined)('wss://a.slack.com/', handlers);
    const thrown = guardedSocket('slack', ['*.slack.com'], () => {
      throw new SyntaxError('bad url');
    })('wss://a.slack.com/', handlers);
    expect([none, thrown]).toMatchObject([
      { ok: false, error: { code: 'error_extension_socket_unavailable' } },
      { ok: false, error: { code: 'error_extension_socket_unavailable' } },
    ]);
  });
});
