import { describe, expect, test } from 'bun:test';
import { err, ok, problem } from '@edgar/core';
import { checkCredential } from '../../src/credentials/probe';
import { errors } from '../../src/error';
import type { ModelProvider, ProviderCredential } from '../../src/port/provider';

const sentinel = 'sentinel-probe-key-9d1e';
const now = Date.parse('2026-11-28T10:00:00Z');

/**
 * Builds an upstream that answers one status and keeps the request it got.
 * @param status The status.
 * @param headers The answer headers.
 * @returns The sender and the requests.
 */
function upstream(status: number, headers: Record<string, string> = {}) {
  const calls: { url: string; headers: Headers; body: string }[] = [];
  return {
    calls,
    send: (url: string, init: RequestInit) => {
      calls.push({
        url,
        headers: new Headers(init.headers),
        body: typeof init.body === 'string' ? init.body : '',
      });
      return Promise.resolve(new Response('{}', { status, headers }));
    },
  };
}

/** A provider that names its reset in milliseconds in `x-test-reset`, and whose probe posts the credential as a bearer, reads a value starting with `login:` without a call, and cannot read one starting with `bad:`. */
const provider: Pick<ModelProvider, 'id' | 'probe' | 'limits'> = {
  id: 'anthropic',
  limits: {
    perModel: false,
    reset: (headers) => Number(headers.get('x-test-reset') ?? Number.NaN),
  },
  probe: (credential) => {
    if (credential.value.startsWith('bad:'))
      return err(problem(errors, 'error_credential_login_invalid', { reason: 'not a login' }));
    if (credential.value.startsWith('login:')) return ok(undefined);
    return ok({
      url: 'https://models.example.com/v1/check',
      headers: { authorization: `Bearer ${credential.value}` },
      body: '{"max_tokens":1}',
    });
  },
};
const credential: ProviderCredential = { kind: 'api_key', value: sentinel };

describe('checkCredential', () => {
  test("posts the provider's probe as JSON, and a 2xx means the credential works", async () => {
    const answers = upstream(200);
    expect(await checkCredential(answers.send, provider, credential, now)).toEqual(
      ok({ state: 'active' }),
    );
    expect(
      answers.calls.map((sent) => [
        sent.url,
        sent.headers.get('content-type'),
        sent.headers.get('authorization'),
        sent.body,
      ]),
    ).toEqual([
      [
        'https://models.example.com/v1/check',
        'application/json',
        `Bearer ${sentinel}`,
        '{"max_tokens":1}',
      ],
    ]);
  });

  test('makes no call for a credential the provider checks by reading it, and passes on why it cannot read one', async () => {
    const answers = upstream(200);
    const results = await Promise.all([
      checkCredential(answers.send, provider, { ...credential, value: 'login:x' }, now),
      checkCredential(answers.send, provider, { ...credential, value: 'bad:x' }, now),
    ]);
    expect(results.map((result) => (result.ok ? result.value.state : result.error.code))).toEqual([
      'active',
      'error_credential_login_invalid',
    ]);
    expect(answers.calls).toEqual([]);
  });

  test('a 429 means the credential works but is limited until its reset', async () => {
    const answers = upstream(429, { 'retry-after': '120' });
    expect(await checkCredential(answers.send, provider, credential, now)).toEqual({
      ok: true,
      value: { state: 'limited', until: new Date(now + 120_000) },
    });
  });

  test("reads the provider's own reset when the answer has no retry-after", async () => {
    const answers = upstream(429, { 'x-test-reset': '45000' });
    expect(await checkCredential(answers.send, provider, credential, now)).toEqual({
      ok: true,
      value: { state: 'limited', until: new Date(now + 45_000) },
    });
  });

  test('a 401 or 403 is refused, any other status is a failed check, and no answer is unreachable', async () => {
    const results = await Promise.all([
      checkCredential(upstream(401).send, provider, credential, now),
      checkCredential(upstream(403).send, provider, credential, now),
      checkCredential(upstream(500).send, provider, credential, now),
      checkCredential(
        () => Promise.reject(new TypeError('fetch failed')),
        provider,
        credential,
        now,
      ),
    ]);
    expect(results.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'error_credential_refused',
      'error_credential_refused',
      'error_credential_check_failed',
      'error_upstream_unreachable',
    ]);
    expect(JSON.stringify(results)).not.toContain(sentinel);
  });
});
