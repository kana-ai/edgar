import { describe, expect, test } from 'bun:test';
import { FetchRefused, inBackground, Secret } from '@edgar/core';
import { z } from 'zod';
import {
  apiVersion,
  githubApi,
  issueAddress,
  keptAnswers,
  keptBytes,
  keptEntryBytes,
  maximumBytes,
  parsedRest,
  rest,
  repositoryOf,
} from '../../src/client/rest';
import { fixedCredential } from '../../src/client/token';
import { answer, fixture, replay } from '../fixtures/replay';

/**
 * Sends one call through a fake fetcher.
 * @param answers The fetcher's answers.
 * @param extra The method, body and ETag.
 * @returns The result and what was sent.
 */
async function call(
  answers: readonly (Response | Error)[],
  extra: { readonly method?: 'GET' | 'POST'; readonly body?: unknown; readonly etag?: string } = {},
) {
  const fake = replay(answers);
  const result = await rest(
    {
      fetch: fake.fetch,
      token: fixedCredential(new Secret('ghp_token')),
      method: 'GET',
      path: '/repos/octocat/Hello-World/issues',
      operation: 'issues.list',
      target: 'octocat/Hello-World',
      ...extra,
    },
    new AbortController().signal,
  );
  return { result, sent: fake.sent };
}

describe('rest under a held quota', () => {
  const reset = new Date('2099-01-01T00:00:00.000Z');

  /**
   * Sends one GET through a credential whose quota is held for background calls only.
   * @param signal The call's signal.
   * @returns The result and what was sent.
   */
  async function heldCall(signal: AbortSignal) {
    const fake = replay([await fixture('issues')]);
    const token = {
      ...fixedCredential(new Secret('ghp_token')),
      held: (_resource: string, background: boolean) => (background ? reset : undefined),
    };
    const result = await rest(
      {
        fetch: fake.fetch,
        token,
        method: 'GET',
        path: '/repos/acme/app/pulls/1',
        operation: 'pulls.get',
        target: 'acme/app',
      },
      signal,
    );
    return { result, sent: fake.sent };
  }

  test('sends nothing for a background call and answers rate limited until the reset', async () => {
    const { result, sent } = await heldCall(inBackground(new AbortController().signal));
    expect(sent).toEqual([]);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'error_github_rate_limited',
        kind: 'rate_limited',
        retry: 'temporary',
        progress: 'not_sent',
        retryAt: reset,
        operation: 'pulls.get',
      },
    });
  });

  test("sends a step's call while only background calls are held", async () => {
    const { result, sent } = await heldCall(new AbortController().signal);
    expect([result.ok, sent.length]).toEqual([true, 1]);
  });
});

describe('rest with kept answers', () => {
  test('reads an unchanged answer again as a conditional read, and hands back the kept answer for the 304', async () => {
    const fake = replay([await fixture('issues'), await fixture('unchanged')]);
    const token = { ...fixedCredential(new Secret('ghp_token')), answers: keptAnswers() };
    const read = () =>
      rest(
        {
          fetch: fake.fetch,
          token,
          method: 'GET',
          path: '/repos/acme/app/issues',
          operation: 'issues.list',
          target: 'acme/app',
        },
        new AbortController().signal,
      );
    const first = await read();
    const second = await read();
    expect(sent(fake)).toEqual([null, first.ok ? first.value.etag : 'unread']);
    expect(second).toEqual(first);
  });

  test('keeps nothing for a call that names its own ETag or writes', async () => {
    const fake = replay([await fixture('issues'), answer(201, { id: 1 })]);
    const token = { ...fixedCredential(new Secret('ghp_token')), answers: keptAnswers() };
    const base = {
      fetch: fake.fetch,
      token,
      path: '/repos/acme/app/issues',
      operation: 'issues.list',
      target: 'acme/app',
    };
    await rest({ ...base, method: 'GET', etag: null }, new AbortController().signal);
    await rest({ ...base, method: 'POST', body: {} }, new AbortController().signal);
    expect(token.answers.entries.size).toBe(0);
  });
});

describe('rest keeping answers within bounds', () => {
  /**
   * An answer with an ETag and a JSON string body of about this many bytes.
   * @param bytes The body's size.
   * @param tag The ETag.
   * @returns The response.
   */
  function sized(bytes: number, tag: string): Response {
    return new Response(JSON.stringify('x'.repeat(bytes - 2)), {
      status: 200,
      headers: { etag: tag, 'content-type': 'application/json' },
    });
  }

  /**
   * Reads one path through a credential that keeps answers.
   * @param token The credential.
   * @param fetch The fetcher.
   * @param path The path.
   * @returns The result.
   */
  function read(
    token: ReturnType<typeof fixedCredential> & {
      readonly answers: ReturnType<typeof keptAnswers>;
    },
    fetch: ReturnType<typeof replay>['fetch'],
    path: string,
  ) {
    return rest(
      { fetch, token, method: 'GET', path, operation: 'pulls.get', target: 'acme/app' },
      new AbortController().signal,
    );
  }

  test('keeps the bodies within the byte bound, drops the least recently used first, and counts a 304 as a use', async () => {
    const quarter = keptEntryBytes;
    const count = keptBytes / quarter;
    const fills = Array.from({ length: count }, (_, index) => sized(quarter, `"t${index}"`));
    const fake = replay([...fills, await fixture('unchanged'), sized(quarter, '"late"')]);
    const token = { ...fixedCredential(new Secret('ghp_token')), answers: keptAnswers() };
    for (let index = 0; index < count; index += 1) await read(token, fake.fetch, `/p/${index}`);
    await read(token, fake.fetch, '/p/0');
    await read(token, fake.fetch, '/p/late');
    expect(token.answers.bytes).toBeLessThanOrEqual(keptBytes);
    expect([...token.answers.entries.keys()]).toEqual([
      ...Array.from({ length: count - 2 }, (_, index) => `/p/${index + 2}`),
      '/p/0',
      '/p/late',
    ]);
  });

  test('keeps no body over the bound for one answer', async () => {
    const fake = replay([sized(keptEntryBytes + 1, '"big"')]);
    const token = { ...fixedCredential(new Secret('ghp_token')), answers: keptAnswers() };
    await read(token, fake.fetch, '/p/big');
    expect([token.answers.entries.size, token.answers.bytes]).toEqual([0, 0]);
  });
});

/**
 * Reads the If-None-Match header of every call a fake fetcher saw.
 * @param fake The fake fetcher.
 * @returns Each call's header, null when it sent none.
 */
function sent(fake: ReturnType<typeof replay>): (string | null)[] {
  return fake.sent.map((call) => call.headers.get('if-none-match'));
}

describe('rest', () => {
  test('calls the API host once with the bearer token, the pinned version, the user agent and no redirects', async () => {
    const { result, sent } = await call([await fixture('issues')]);
    expect(result).toMatchObject({ ok: true, value: { status: 200 } });
    expect(result.ok ? result.value.etag : null).toMatch(/^"/);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: `${githubApi}/repos/octocat/Hello-World/issues`,
      init: { method: 'GET', redirect: 'manual' },
    });
    expect([
      sent[0]?.headers.get('authorization'),
      sent[0]?.headers.get('x-github-api-version'),
      sent[0]?.headers.get('user-agent'),
      sent[0]?.headers.get('if-none-match'),
    ]).toEqual(['Bearer ghp_token', apiVersion, 'edgar', null]);
    expect(githubApi).toBe('https://api.github.com');
  });

  test('sends the cached ETag and turns a 304 into an answer with no body', async () => {
    const { result, sent } = await call([await fixture('unchanged')], { etag: '"abc"' });
    expect(sent[0]?.headers.get('if-none-match')).toBe('"abc"');
    expect(result).toMatchObject({ ok: true, value: { status: 304, body: undefined } });
  });

  test('sends a JSON body for a write', async () => {
    const { sent } = await call([answer(201, { id: 1 })], { method: 'POST', body: { body: 'hi' } });
    expect(sent[0]?.body).toEqual({ body: 'hi' });
    expect(sent[0]?.headers.get('content-type')).toBe('application/json');
  });

  test('reads an empty success body as no body', async () => {
    const { result } = await call([new Response(null, { status: 204 })]);
    expect(result).toMatchObject({ ok: true, value: { status: 204, body: undefined } });
  });

  test.each([
    ['GET', 'temporary'],
    ['POST', 'permanent'],
  ] as const)(
    'maps a lost answer to %s unavailable, sent without answer: %s',
    async (method, retry) => {
      const { result } = await call([new TypeError('network down')], { method });
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'error_github_unavailable', progress: 'sent_without_answer', retry },
      });
    },
  );

  test.each([
    ['GET', 'temporary'],
    ['POST', 'permanent'],
  ] as const)(
    'maps a body read cut off after a 2xx, for %p, to unavailable sent without answer: %s',
    async (how, retry) => {
      const cut = new ReadableStream({
        pull: (controller) => controller.error(new DOMException('timed out', 'TimeoutError')),
      });
      const { result } = await call([new Response(cut, { status: 200 })], { method: how });
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'error_github_unavailable', progress: 'sent_without_answer', retry },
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
        code: 'error_github_fetch_refused',
        retry: 'permanent',
        progress: 'not_sent',
        cause: refused,
      },
    });
  });

  test.each([
    ['GET', 'issues.list'],
    ['POST', 'comment.create'],
  ] as const)(
    'maps a redirect on a %s to a permanent refusal that names the redirect, never the token',
    async (method, operation) => {
      const moved = answer(301, null, { location: 'https://api.github.com/repositories/1/issues' });
      const fake = replay([moved]);
      const result = await rest(
        {
          fetch: fake.fetch,
          token: fixedCredential(new Secret('ghp_token')),
          method,
          path: '/repos/octocat/Hello-World/issues',
          operation,
          target: 'octocat/Hello-World',
        },
        new AbortController().signal,
      );
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'error_github_redirected',
          kind: 'rejected',
          retry: 'permanent',
          progress: 'refused',
          vendorCode: '301',
        },
      });
      expect(JSON.stringify(result)).not.toContain('ghp_token');
    },
  );

  test('refuses a body over the size cap', async () => {
    const { result } = await call([new Response('x'.repeat(maximumBytes + 1), { status: 200 })]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_bad_answer' } });
  });

  test('maps a success body that is not JSON to a bad answer', async () => {
    const { result } = await call([new Response('<html>', { status: 200 })]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_bad_answer' } });
  });
});

describe('parsedRest', () => {
  const Answer = z.object({ id: z.int() });

  /**
   * Sends one GET through a fake fetcher and parses the answer.
   * @param answers The fetcher's answers.
   * @returns The parsed result.
   */
  function parse(answers: readonly (Response | Error)[]) {
    return parsedRest(
      {
        fetch: replay(answers).fetch,
        token: fixedCredential(new Secret('ghp_token')),
        method: 'GET',
        path: '/repos/octocat/Hello-World/issues/1',
        operation: 'issues.get',
        target: 'octocat/Hello-World',
      },
      Answer,
      new AbortController().signal,
    );
  }

  test('returns the body parsed by the schema', async () => {
    expect(await parse([answer(200, { id: 7 })])).toEqual({ ok: true, value: { id: 7 } });
  });

  test('maps a body of the wrong shape to a bad answer of a read, keeping its operation and target', async () => {
    expect(await parse([answer(200, { id: 'seven' })])).toMatchObject({
      ok: false,
      error: {
        code: 'error_github_bad_answer',
        progress: 'bad_answer',
        operation: 'issues.get',
        target: 'octocat/Hello-World',
      },
    });
  });

  test('passes a failed call through unchanged', async () => {
    expect(await parse([answer(404, { message: 'Not Found' })])).toMatchObject({
      ok: false,
      error: { code: 'error_github_not_found' },
    });
  });
});

describe('issueAddress', () => {
  test('parses owner/name#number into the issue path', () => {
    expect(issueAddress('octocat/Hello-World#566', 'x')).toEqual({
      ok: true,
      value: {
        repo: 'octocat/Hello-World',
        number: 566,
        path: '/repos/octocat/Hello-World/issues/566',
      },
    });
  });

  test.each([
    'octocat/..#1',
    '../x#1',
    'octocat/Hello-World#0',
    'octocat/Hello-World',
    'a/b#1/comments',
  ])('refuses %s', (target) => {
    expect(issueAddress(target, 'x')).toMatchObject({
      ok: false,
      error: { code: 'error_github_target_invalid', progress: 'not_sent' },
    });
  });
});

describe('repositoryOf', () => {
  test('reads the repository of an issue, a pull request and an alert from its upstream id, and none from another id', () => {
    expect(repositoryOf('octo/example#12')).toBe('octo/example');
    expect(repositoryOf('octo/example/dependabot/3')).toBe('octo/example');
    expect(repositoryOf('card-12')).toBeUndefined();
    expect(repositoryOf('octo/example#0')).toBeUndefined();
  });
});
