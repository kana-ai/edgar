import { describe, expect, test } from 'bun:test';
import { Secret, type Fetcher } from '@edgar/core';
import { githubReader } from '../../src/client/github';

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
  const reader = githubReader({
    fetch,
    token: new Secret('test-token-never-logged'),
    now: () => now,
  });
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
});
