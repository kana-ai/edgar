import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { graphqlFailure } from '../../src/client/mapping';
import { rest } from '../../src/client/rest';
import { fixedCredential } from '../../src/client/token';
import { answer, fixture, replay } from '../fixtures/replay';

const token = 'ghp_test_token_never_logged';

/**
 * Sends one call answered by the given response.
 * @param response The answer.
 * @param method The method; GET reads, anything else writes.
 * @returns The result.
 */
async function call(response: Response, method: 'GET' | 'POST' = 'GET') {
  const fake = replay([response]);
  return rest(
    {
      fetch: fake.fetch,
      token: fixedCredential(new Secret(token)),
      method,
      path: '/repos/octocat/Hello-World/issues',
      operation: 'issues.list',
      target: 'octocat/Hello-World',
    },
    new AbortController().signal,
  );
}

/** GitHub's documented 403 bodies for a Dependabot alerts list: alerts turned off, and a fine-grained token without the permission. */
const alertRefusals = [
  ['alerts turned off', 'Dependabot alerts are disabled for this repository.'],
  ['a token without the permission', 'Resource not accessible by personal access token'],
] as const;

describe('githubFailure', () => {
  test.each(alertRefusals)(
    'maps a 403 for %s on the Dependabot alerts list to a permanent alerts refusal',
    async (_case, message) => {
      const fake = replay([
        answer(403, {
          message,
          documentation_url:
            'https://docs.github.com/rest/dependabot/alerts#list-dependabot-alerts-for-a-repository',
          status: '403',
        }),
      ]);
      const request = {
        fetch: fake.fetch,
        token: fixedCredential(new Secret(token)),
        method: 'GET' as const,
        path: '/repos/octocat/Hello-World/dependabot/alerts',
        operation: 'dependabot.alerts',
        target: 'octocat/Hello-World',
      };
      expect(await rest(request, new AbortController().signal)).toMatchObject({
        ok: false,
        error: {
          code: 'error_github_alerts_denied',
          kind: 'denied',
          retry: 'permanent',
          progress: 'refused',
          vendorCode: '403',
        },
      });
    },
  );

  test.each([
    ['errors/unauthenticated', 'error_github_unauthenticated', 'unauthenticated', '401'],
    ['errors/missing', 'error_github_not_found', 'not_found', '404'],
    ['errors/invalid', 'error_github_invalid', 'invalid', 'invalid'],
  ])('maps the captured %s answer to a permanent %s', async (name, code, kind, vendorCode) => {
    expect(await call(await fixture(name))).toMatchObject({
      ok: false,
      error: {
        code,
        kind,
        vendorCode,
        retry: 'permanent',
        progress: 'refused',
        provider: 'github',
        target: 'octocat/Hello-World',
      },
    });
  });

  test('maps a captured 404 on a write to a temporary not found, keeping what GitHub said', async () => {
    const result = await call(await fixture('errors/missing'), 'POST');
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'error_github_not_found',
        kind: 'not_found',
        vendorCode: '404',
        retry: 'temporary',
        progress: 'refused',
      },
    });
    if (result.ok) throw new Error('expected a failure');
    expect(result.error.message).toBe(
      'GitHub found nothing for issues.list. GitHub said: 404 Not Found.',
    );
  });

  test('keeps a 404 on a read permanent, with what GitHub said', async () => {
    const result = await call(await fixture('errors/missing'));
    expect(result).toMatchObject({ ok: false, error: { retry: 'permanent' } });
    if (result.ok) throw new Error('expected a failure');
    expect(result.error.message).toEndWith('GitHub said: 404 Not Found.');
  });

  test('never keeps a token GitHub echoes, and cuts a long message short', async () => {
    const echoed = `Bad credentials for ${token} ${'x'.repeat(300)}`;
    const result = await call(answer(401, { message: echoed }), 'POST');
    if (result.ok) throw new Error('expected a failure');
    expect(result.error.message).not.toContain(token);
    expect(result.error.message).toContain('GitHub said: 401 Bad credentials for [redacted]');
    expect(result.error.message.length).toBeLessThan(300);
  });

  test('maps a 403 with no rate limit left to a temporary rate limit until the reset', async () => {
    const result = await call(await fixture('errors/limited'));
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_github_rate_limited', kind: 'rate_limited', retry: 'temporary' },
    });
    if (result.ok) throw new Error('expected a failure');
    expect(result.error.message).toContain(new Date(1795840320 * 1000).toISOString());
    expect(result.error.retryAt?.getTime()).toBe(1795840320 * 1000);
  });

  test('maps the captured secondary rate limit to a temporary refusal, retried after a minute', async () => {
    const before = Date.now();
    const result = await call(await fixture('errors/secondary'));
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'error_github_rate_limited',
        retry: 'temporary',
        progress: 'refused',
        vendorCode: '403',
      },
    });
    if (result.ok) throw new Error('expected a failure');
    const reset = Date.parse(/until (\S+)\./.exec(result.error.message)?.[1] ?? '');
    expect(reset - before).toBeGreaterThanOrEqual(60_000);
    expect(reset - before).toBeLessThan(61_000);
  });

  test.each([
    ['a 429', 429, {}],
    ['a 403 with Retry-After', 403, { 'retry-after': '60' }],
  ])('maps %s to a temporary rate limit', async (_case, status, headers) => {
    expect(await call(answer(status, { message: 'slow down' }, headers))).toMatchObject({
      ok: false,
      error: { code: 'error_github_rate_limited', retry: 'temporary' },
    });
  });

  test.each([
    [
      'a 403 with some rate limit left',
      403,
      { 'x-ratelimit-remaining': '1' },
      'error_github_denied',
    ],
    ['a plain 403', 403, {}, 'error_github_denied'],
    ['an unclassified status', 418, {}, 'error_github_unexpected'],
  ])('maps the near miss %s to a permanent %s', async (_case, status, headers, code) => {
    expect(await call(answer(status, { message: 'no' }, headers))).toMatchObject({
      ok: false,
      error: { code, retry: 'permanent' },
    });
  });

  test('keeps a server error temporary for a read and permanent for a write', async () => {
    const read = await call(answer(502, null), 'GET');
    const write = await call(answer(502, null), 'POST');
    expect([read, write]).toMatchObject([
      {
        ok: false,
        error: { code: 'error_github_unavailable', retry: 'temporary', progress: 'bad_answer' },
      },
      {
        ok: false,
        error: { code: 'error_github_unavailable', retry: 'permanent', progress: 'bad_answer' },
      },
    ]);
  });

  test('keeps the status and body in the cause and never the token', async () => {
    const result = await call(await fixture('errors/unauthenticated'));
    expect(result).toMatchObject({
      ok: false,
      error: { cause: { status: 401, body: { message: 'Bad credentials' } } },
    });
    expect(JSON.stringify(result)).not.toContain(token);
  });
});

describe('graphqlFailure', () => {
  test("reads GitHub's untyped answer to a branch move from a stale expected head as a conflict, and the same answer to any other call as unexpected", () => {
    const listed = [{ message: 'Something went wrong while executing your query.' }];
    const target = 'octo/example';
    const moved = graphqlFailure({ operation: 'git.refs.update', target, read: false }, listed);
    const other = graphqlFailure({ operation: 'commits.create', target, read: false }, listed);
    expect([moved.code, moved.retry, other.code, other.retry]).toEqual([
      'error_github_conflict',
      'permanent',
      'error_github_unexpected',
      'permanent',
    ]);
  });
});
