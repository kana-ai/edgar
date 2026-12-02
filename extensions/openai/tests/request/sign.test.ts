import { describe, expect, test } from 'bun:test';
import { outgoing, probe } from '../../src/request/sign';

const key = 'sentinel-openai-key';
const body = '{"model":"gpt-5-codex","input":"hi"}';
const request = {
  call: '/v1/responses',
  search: '?beta=true',
  body,
  headers: new Headers({ 'openai-beta': 'assistants=v2', cookie: 'c=1' }),
};

/**
 * Encodes one part of a JSON web token.
 * @param value The part.
 * @returns The part, base64url.
 */
const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('outgoing', () => {
  test('sends an API key to the OpenAI API and a ChatGPT login to the ChatGPT backend with its account, the same body, and no client header', () => {
    expect([
      outgoing(request, { kind: 'api_key', value: key }),
      outgoing(request, { kind: 'subscription', value: 'sentinel-access', account: 'account-1' }),
    ]).toEqual([
      {
        url: 'https://api.openai.com/v1/responses?beta=true',
        headers: { authorization: `Bearer ${key}` },
        body,
      },
      {
        url: 'https://chatgpt.com/backend-api/codex/responses?beta=true',
        headers: {
          authorization: 'Bearer sentinel-access',
          'chatgpt-account-id': 'account-1',
          originator: 'codex_cli_rs',
        },
        body,
      },
    ]);
  });
});

describe('probe', () => {
  test('tests an API key with a small Responses call', () => {
    const sent = probe({ kind: 'api_key', value: key });
    expect(sent.ok && sent.value?.url).toBe('https://api.openai.com/v1/responses');
    expect(sent.ok && sent.value?.headers).toEqual({ authorization: `Bearer ${key}` });
  });

  test('reads a ChatGPT login without a call, since renewing it would rotate its refresh token, and refuses a login that is not one', () => {
    const tokens = {
      id_token: `${part({})}.${part({})}.sig`,
      access_token: 'a',
      refresh_token: 'r',
      account_id: 'x',
    };
    const login = (value: unknown) => probe({ kind: 'subscription', value: JSON.stringify(value) });
    const results = [
      login({ auth_mode: 'chatgpt', tokens }),
      login({ auth_mode: 'apikey', OPENAI_API_KEY: key }),
    ];
    expect(results.map((result) => (result.ok ? result.value : result.error.code))).toEqual([
      undefined,
      'error_credential_login_invalid',
    ]);
  });
});
