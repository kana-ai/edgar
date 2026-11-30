import { describe, expect, test } from 'bun:test';
import { Secret, type Fetcher } from '@edgar/core';
import { generateKeyPairSync } from 'node:crypto';
import { githubCredential, githubReader } from '../../src/client/github';

const signal = new AbortController().signal;
const now = Date.parse('2026-11-28T10:00:00Z');
const call = { operation: 'github.search', target: 'acme' };

/**
 * Reads GitHub once through a fake fetcher that gives one answer.
 * @param answer The response, or an error to throw.
 * @returns The result, and the URL and headers sent.
 */
async function read(answer: Response | Error) {
  const sent: { url: string; headers: unknown }[] = [];
  const fetch: Fetcher = async (url, init) => {
    sent.push({ url, headers: init.headers });
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const credential = githubCredential(
    { GITHUB_TOKEN: new Secret('test-token-never-logged') },
    fetch,
  );
  if (credential === undefined) throw new Error('no credential');
  const reader = githubReader({ fetch, credential, now: () => now });
  const query = new URLSearchParams({ q: 'is:pr', per_page: '100' });
  const result = await reader.get(call, '/search/issues', query, signal);
  return { result, sent };
}

/**
 * Builds a GitHub error answer.
 * @param status The status.
 * @param headers Extra headers.
 * @returns The response.
 */
function failed(status: number, headers: Record<string, string> = {}) {
  return new Response(
    JSON.stringify({ message: 'refused', documentation_url: 'https://example.com' }),
    {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    },
  );
}

describe('githubReader', () => {
  test('reads the REST API with the token, and returns the JSON', async () => {
    const { result, sent } = await read(Response.json({ total_count: 0, items: [] }));
    expect(result).toMatchObject({ ok: true, value: { json: { total_count: 0, items: [] } } });
    expect(sent).toEqual([
      {
        url: 'https://api.github.com/search/issues?q=is%3Apr&per_page=100',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: 'Bearer test-token-never-logged',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'edgar-vanta',
        },
      },
    ]);
  });

  test.each([
    [failed(401), 'error_vanta_github_unauthenticated', 'permanent'],
    [failed(403), 'error_vanta_github_denied', 'permanent'],
    [
      failed(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now / 1000 + 60) }),
      'error_vanta_github_rate_limited',
      'temporary',
    ],
    [failed(429, { 'retry-after': '30' }), 'error_vanta_github_rate_limited', 'temporary'],
    [
      Response.json(
        {
          message:
            'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.',
          documentation_url: 'https://docs.github.com/rest/overview/rate-limits-for-the-rest-api',
        },
        { status: 403 },
      ),
      'error_vanta_github_rate_limited',
      'temporary',
    ],
    [failed(404), 'error_vanta_github_not_found', 'permanent'],
    [failed(422), 'error_vanta_github_invalid', 'permanent'],
    [failed(503), 'error_vanta_github_unavailable', 'temporary'],
    [failed(418), 'error_vanta_github_unexpected', 'permanent'],
    [new Response('not json', { status: 200 }), 'error_vanta_github_bad_answer', 'permanent'],
    [new Error('connection reset'), 'error_vanta_github_unavailable', 'temporary'],
  ])('classifies a failed answer by its status, %#', async (answer, code, retry) => {
    const { result } = await read(answer);
    expect(result).toMatchObject({ ok: false, error: { code, retry, provider: 'github' } });
    expect(JSON.stringify(result)).not.toContain('test-token-never-logged');
  });

  test('keeps the status GitHub answered as the vendor code', async () => {
    const { result } = await read(failed(404));
    expect(result).toMatchObject({ ok: false, error: { vendorCode: '404' } });
  });
});

describe('githubCredential', () => {
  const pair = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const app = {
    GITHUB_APP_ID: '123456',
    GITHUB_APP_INSTALLATION_ID: '42',
    GITHUB_APP_PRIVATE_KEY: new Secret(pair.privateKey),
  };

  /**
   * Builds a fake GitHub that issues an installation token, or refuses it, and answers every read.
   * @param issued The answer to the installation token request.
   * @returns The fetcher and each call's method, path and authorization.
   */
  function forge(issued: () => Response) {
    const sent: string[] = [];
    const fetch: Fetcher = async (url, init) => {
      const authorization = new Headers(init.headers).get('authorization') ?? '';
      const scheme = authorization.startsWith('Bearer ey') ? 'jwt' : authorization;
      sent.push(`${init.method ?? 'GET'} ${new URL(url).pathname} ${scheme}`);
      return url.endsWith('/access_tokens')
        ? issued()
        : Response.json({ total_count: 0, items: [] });
    };
    return { fetch, sent };
  }

  test('signs in as the GitHub App with its three variables, and reads with its installation token', async () => {
    const fake = forge(() =>
      Response.json(
        { token: 'ghs_installation', expires_at: '2099-01-01T00:00:00Z' },
        { status: 201 },
      ),
    );
    const credential = githubCredential(app, fake.fetch);
    if (credential === undefined) throw new Error('no credential');
    const reader = githubReader({ fetch: fake.fetch, credential, now: () => now });
    const query = new URLSearchParams({ q: 'is:pr' });
    expect((await reader.get(call, '/search/issues', query, signal)).ok).toBe(true);
    expect((await reader.get(call, '/search/issues', query, signal)).ok).toBe(true);
    expect(fake.sent).toEqual([
      'POST /app/installations/42/access_tokens jwt',
      'GET /search/issues Bearer ghs_installation',
      'GET /search/issues Bearer ghs_installation',
    ]);
  });

  test('reads nothing when GitHub refuses the installation token, and signs in no way without variables', async () => {
    const fake = forge(() => Response.json({ message: 'Bad credentials' }, { status: 401 }));
    const credential = githubCredential(app, fake.fetch);
    if (credential === undefined) throw new Error('no credential');
    const reader = githubReader({ fetch: fake.fetch, credential, now: () => now });
    const result = await reader.get(call, '/search/issues', new URLSearchParams(), signal);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_github_app_refused', retry: 'permanent' },
    });
    expect(fake.sent).toEqual(['POST /app/installations/42/access_tokens jwt']);
    expect(githubCredential({}, fake.fetch)).toBeUndefined();
  });
});
