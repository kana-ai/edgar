import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { query, send, validNames } from '../../src/forge/request';
import { answer, fixture, replay } from '../fixtures/replay';

const token = 'ghp_forge_token_never_logged';

const signal = new AbortController().signal;

/**
 * Builds a forge context over a fake fetcher.
 * @param answers The fetcher's answers, in order.
 * @returns The context and what the fetcher received.
 */
function contextWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  return {
    context: { environment: { GITHUB_TOKEN: new Secret(token) }, fetch: fake.fetch },
    sent: fake.sent,
  };
}

describe('validNames', () => {
  test.each([
    ['repository', 'octo/example'],
    ['repository', 'octo-org/hello.world_2'],
    ['branch', 'main'],
    ['branch', 'edgar/run-1'],
    ['commit', '6dcb09b5b57875f334f61aebed695e2e4193db5e'],
    ['check run', '4001'],
    ['pull request', '42'],
  ] as const)('accepts the %s %s', (kind, value) => {
    expect(validNames('x', [[kind, value]])).toEqual({ ok: true, value: undefined });
  });

  test.each([
    ['repository', 'octo'],
    ['repository', 'octo/..'],
    ['repository', 'octo/example/pulls'],
    ['repository', 'octo/exa mple'],
    ['branch', 'a/../b'],
    ['branch', 'run.lock'],
    ['branch', '-run'],
    ['branch', 'run?x=1'],
    ['branch', 'run#1'],
    ['branch', 'run.'],
    ['branch', ''],
    ['commit', '6DCB09B5B57875F334F61AEBED695E2E4193DB5E'],
    ['commit', 'abc'],
    ['check run', '0'],
    ['pull request', '-1'],
  ] as const)('refuses the %s %p before any request', (kind, value) => {
    expect(validNames('x', [[kind, value]])).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid', kind: 'rejected', progress: 'not_sent' },
    });
  });
});

describe('send', () => {
  test('parses a success with the schema', async () => {
    const { context, sent } = contextWith([answer(200, { id: 1 })]);
    const request = { method: 'GET', path: '/repos/octo/example', operation: 'repos.get' } as const;
    const result = await send(
      context,
      { ...request, repository: 'octo/example' },
      z.object({ id: z.int() }),
      signal,
    );
    expect(result).toEqual({ ok: true, value: { id: 1 } });
    expect(sent[0]?.headers.get('authorization')).toBe(`Bearer ${token}`);
  });

  test('maps a success of the wrong shape to a bad answer', async () => {
    const { context } = contextWith([answer(200, { id: 'one' })]);
    const request = { method: 'GET', path: '/repos/octo/example', operation: 'repos.get' } as const;
    const result = await send(
      context,
      { ...request, repository: 'octo/example' },
      z.object({ id: z.int() }),
      signal,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_bad_answer' } });
  });

  test('refuses a 3xx without following it, so the token goes nowhere else', async () => {
    const moved = answer(301, null, {
      location: 'https://elsewhere.example.com/repos/octo/example',
    });
    const { context, sent } = contextWith([moved]);
    const request = { method: 'GET', path: '/repos/octo/example', operation: 'repos.get' } as const;
    const result = await send(
      context,
      { ...request, repository: 'octo/example' },
      z.unknown(),
      signal,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_github_redirected', retry: 'permanent', progress: 'refused' },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.init.redirect).toBe('manual');
    expect(JSON.stringify(result)).not.toContain(token);
  });

  test('sends nothing once the signal is aborted', async () => {
    const { context, sent } = contextWith([]);
    const stop = new AbortController();
    stop.abort();
    const request = { method: 'GET', path: '/repos/octo/example', operation: 'repos.get' } as const;
    const result = await send(
      context,
      { ...request, repository: 'octo/example' },
      z.unknown(),
      stop.signal,
    );
    expect(result).toMatchObject({ ok: false, error: { progress: 'not_sent' } });
    expect(sent).toHaveLength(0);
  });
});

describe('query', () => {
  const document = 'query { viewer { login } }';
  const request = { operation: 'viewer.get', repository: 'octo/example', document, variables: {} };

  test('posts the document to the GraphQL endpoint and parses its data', async () => {
    const { context, sent } = contextWith([answer(200, { data: { viewer: { login: 'octo' } } })]);
    const result = await query(
      context,
      request,
      z.object({ viewer: z.object({ login: z.string() }) }),
      signal,
    );
    expect(result).toEqual({ ok: true, value: { viewer: { login: 'octo' } } });
    expect(sent[0]).toMatchObject({
      url: 'https://api.github.com/graphql',
      init: { method: 'POST', redirect: 'manual' },
      body: { query: document, variables: {} },
    });
  });

  test('maps a moved branch to a permanent conflict, on the captured answer', async () => {
    const { context } = contextWith([await fixture('forge/commit/moved')]);
    expect(await query(context, request, z.unknown(), signal)).toMatchObject({
      ok: false,
      error: {
        code: 'error_github_conflict',
        kind: 'conflict',
        retry: 'permanent',
        vendorCode: 'STALE_DATA',
      },
    });
  });

  test.each([
    ['NOT_FOUND', 'error_github_not_found', 'permanent'],
    ['FORBIDDEN', 'error_github_denied', 'permanent'],
    ['UNPROCESSABLE', 'error_github_invalid', 'permanent'],
    ['RATE_LIMITED', 'error_github_rate_limited', 'temporary'],
    ['SOMETHING_NEW', 'error_github_unexpected', 'permanent'],
  ])('maps the GraphQL error type %s to %s, %s', async (type, code, retry) => {
    const { context } = contextWith([
      answer(200, { data: null, errors: [{ type, message: 'no' }] }),
    ]);
    expect(await query(context, request, z.unknown(), signal)).toMatchObject({
      ok: false,
      error: { code, retry, vendorCode: type },
    });
  });

  test('maps an answer with neither data nor errors to a bad answer', async () => {
    const { context } = contextWith([answer(200, { data: null })]);
    expect(await query(context, request, z.unknown(), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_bad_answer' },
    });
  });

  test('keeps the token out of a GraphQL failure', async () => {
    const { context } = contextWith([await fixture('errors/unauthenticated')]);
    const result = await query(context, request, z.unknown(), signal);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_unauthenticated' } });
    expect(JSON.stringify(result)).not.toContain(token);
  });
});
