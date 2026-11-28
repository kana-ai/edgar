import { describe, expect, test } from 'bun:test';
import { checkCredential, type Probe } from '../../src/credentials/probe';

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

const subscription: Probe = { provider: 'anthropic', kind: 'subscription', value: sentinel };

describe('checkCredential', () => {
  test('sends a subscription token as a bearer with the beta flag and the Claude Code system line', async () => {
    const answers = upstream(200);
    expect(await checkCredential(answers.send, subscription, now)).toEqual({
      ok: true,
      value: { state: 'active' },
    });
    const [sent] = answers.calls;
    expect(sent?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(sent?.headers.get('authorization')).toBe(`Bearer ${sentinel}`);
    expect(sent?.headers.get('anthropic-beta')).toBe('oauth-2025-04-20');
    expect(sent?.headers.get('x-api-key')).toBeNull();
    expect(sent?.body).toContain('"max_tokens":1');
    expect(sent?.body).toContain("You are Claude Code, Anthropic's official CLI for Claude.");
  });

  test('sends an Anthropic API key in x-api-key and an OpenAI key as a bearer', async () => {
    const anthropic = upstream(200);
    await checkCredential(
      anthropic.send,
      { provider: 'anthropic', kind: 'api_key', value: sentinel },
      now,
    );
    const openai = upstream(200);
    await checkCredential(
      openai.send,
      { provider: 'openai', kind: 'api_key', value: sentinel },
      now,
    );
    expect([
      anthropic.calls[0]?.headers.get('x-api-key'),
      anthropic.calls[0]?.headers.get('authorization'),
      openai.calls[0]?.url,
      openai.calls[0]?.headers.get('authorization'),
    ]).toEqual([sentinel, null, 'https://api.openai.com/v1/responses', `Bearer ${sentinel}`]);
  });

  test('reads a ChatGPT login without calling anyone, since renewing it would rotate its refresh token', async () => {
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const idToken = `${part({})}.${part({})}.sig`;
    const tokens = { id_token: idToken, access_token: 'a', refresh_token: 'r', account_id: 'x' };
    const answers = upstream(200);
    const login = (value: unknown): Probe => ({
      provider: 'openai',
      kind: 'subscription',
      value: JSON.stringify(value),
    });
    const results = await Promise.all([
      checkCredential(answers.send, login({ auth_mode: 'chatgpt', tokens }), now),
      checkCredential(answers.send, login({ auth_mode: 'apikey', OPENAI_API_KEY: sentinel }), now),
    ]);
    expect(results.map((result) => (result.ok ? result.value.state : result.error.code))).toEqual([
      'active',
      'error_credential_login_invalid',
    ]);
    expect(answers.calls).toEqual([]);
  });

  test('a 429 means the credential works but is limited until its reset', async () => {
    const answers = upstream(429, { 'retry-after': '120' });
    expect(await checkCredential(answers.send, subscription, now)).toEqual({
      ok: true,
      value: { state: 'limited', until: new Date(now + 120_000) },
    });
  });

  test('a 401 or 403 is refused, any other status is a failed check, and no answer is unreachable', async () => {
    const results = await Promise.all([
      checkCredential(upstream(401).send, subscription, now),
      checkCredential(upstream(403).send, subscription, now),
      checkCredential(upstream(500).send, subscription, now),
      checkCredential(() => Promise.reject(new TypeError('fetch failed')), subscription, now),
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
