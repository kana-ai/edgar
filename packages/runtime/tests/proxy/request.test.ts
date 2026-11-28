import { describe, expect, test } from 'bun:test';
import { messagesBody, subscriptionBody, subscriptionSystem } from '../../src/proxy/request';

const line = { type: 'text', text: subscriptionSystem };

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

describe('messagesBody', () => {
  const turn = { role: 'user', content: 'Run the tests.' };

  test('accepts a message that carries keys newer Claude Code versions add, such as output_config', () => {
    const body = {
      model: 'm',
      messages: [turn, { ...turn, role: 'assistant', output_config: {} }],
    };
    expect(messagesBody.safeParse(body).success).toBe(true);
  });

  test('still refuses a field that would make the provider fetch something, at the top or in a block', () => {
    const remote = { model: 'm', messages: [turn], mcp_servers: [{ url: 'https://x.test' }] };
    const block = {
      model: 'm',
      messages: [
        {
          role: 'user',
          content: [{ type: 'image', source: { type: 'url', url: 'https://x.test/a.png' } }],
        },
      ],
    };
    expect([messagesBody.safeParse(remote).success, messagesBody.safeParse(block).success]).toEqual(
      [false, false],
    );
  });
});
