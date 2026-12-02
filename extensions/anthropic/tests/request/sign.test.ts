import { describe, expect, test } from 'bun:test';
import { outgoing, probe } from '../../src/request/sign';

const subscriptionSystem = "You are Claude Code, Anthropic's official CLI for Claude.";
const kinds: readonly ('api_key' | 'subscription')[] = ['api_key', 'subscription'];
const line = { type: 'text', text: subscriptionSystem };
const token = 'sentinel-anthropic-token';

/**
 * Signs a Messages call the way the proxy would after admitting it.
 * @param body The checked body.
 * @param kind The credential's kind.
 * @param headers The client's headers.
 * @returns What goes to Anthropic.
 */
const signed = (
  body: string,
  kind: 'api_key' | 'subscription',
  headers: Record<string, string> = {},
) =>
  outgoing(
    { call: '/v1/messages', search: '?beta=true', body, headers: new Headers(headers) },
    { kind, value: token },
  );

/**
 * Reads the body a subscription token sends.
 * @param body The checked body.
 * @returns The body sent.
 */
const subscriptionBody = (body: string): string => signed(body, 'subscription').body;

describe('outgoing', () => {
  test('sends an API key in x-api-key with the allowed beta flags, and a subscription token as a bearer with its own flag added', () => {
    const headers = {
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'claude-code-20250219,mcp-client-2025-11-20',
      cookie: 'c=1',
    };
    expect([signed('{}', 'api_key', headers), signed('{}', 'subscription', headers)]).toEqual([
      {
        url: 'https://api.anthropic.com/v1/messages?beta=true',
        headers: {
          'anthropic-version': '2023-06-01',
          'x-api-key': token,
          'anthropic-beta': 'claude-code-20250219',
        },
        body: '{}',
      },
      {
        url: 'https://api.anthropic.com/v1/messages?beta=true',
        headers: {
          'anthropic-version': '2023-06-01',
          authorization: `Bearer ${token}`,
          'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
        },
        body: '{"system":[{"type":"text","text":"You are Claude Code, Anthropic\'s official CLI for Claude."}]}',
      },
    ]);
  });
});

describe('the beta flags of a call', () => {
  test('keep the flag of the effort a message carries, which Anthropic refuses the call without', () => {
    const body = '{"messages":[{"role":"system","content":[],"output_config":{"effort":"low"}}]}';
    const headers = {
      'anthropic-beta': 'per-turn-control-2026-07-01,mid-conversation-tool-changes-2026-07-01',
    };
    expect(kinds.map((kind) => signed(body, kind, headers).headers['anthropic-beta'])).toEqual([
      'per-turn-control-2026-07-01',
      'per-turn-control-2026-07-01,oauth-2025-04-20',
    ]);
  });
});

describe('probe', () => {
  test('asks for one token, with the subscription flag and system line only on a subscription token', () => {
    const [key, subscription] = kinds.map((kind) => probe({ kind, value: token }));
    expect([key?.ok && key.value.headers, subscription?.ok && subscription.value.headers]).toEqual([
      { 'anthropic-version': '2023-06-01', 'x-api-key': token },
      {
        'anthropic-version': '2023-06-01',
        authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
      },
    ]);
    expect(subscription?.ok && JSON.parse(subscription.value.body)).toMatchObject({
      max_tokens: 1,
      system: subscriptionSystem,
    });
    expect(key?.ok && JSON.parse(key.value.body)).not.toHaveProperty('system');
  });
});

describe('subscriptionBody', () => {
  test('adds the Claude Code system line to a body without one, keeping every other field', () => {
    const body = JSON.stringify({ model: 'm', max_tokens: 1, stream: true });
    expect(JSON.parse(subscriptionBody(body))).toEqual({
      model: 'm',
      max_tokens: 1,
      stream: true,
      system: [line],
    });
  });

  test('puts the line before a system text or blocks of another runtime', () => {
    const text = JSON.stringify({ model: 'm', system: 'Be brief.' });
    const blocks = JSON.stringify({
      model: 'm',
      system: [{ type: 'text', text: 'Be brief.', cache_control: { type: 'ephemeral' } }],
    });
    expect([JSON.parse(subscriptionBody(text)), JSON.parse(subscriptionBody(blocks))]).toEqual([
      { model: 'm', system: [line, { type: 'text', text: 'Be brief.' }] },
      {
        model: 'm',
        system: [line, { type: 'text', text: 'Be brief.', cache_control: { type: 'ephemeral' } }],
      },
    ]);
  });

  test('leaves the bodies of Claude Code and the Agent SDK as they came', () => {
    const code = JSON.stringify({
      model: 'm',
      system: [{ type: 'text', text: 'x-header: 1' }, line],
    });
    const sdk = JSON.stringify({
      model: 'm',
      system:
        "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.",
    });
    expect([subscriptionBody(code), subscriptionBody(sdk)]).toEqual([code, sdk]);
  });

  test('leaves a body it cannot read as it came', () => {
    expect([subscriptionBody('not json'), subscriptionBody('{"system":7}')]).toEqual([
      'not json',
      '{"system":7}',
    ]);
  });
});
