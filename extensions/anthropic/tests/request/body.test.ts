import { describe, expect, test } from 'bun:test';
import { messagesBody } from '../../src/request/body';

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
