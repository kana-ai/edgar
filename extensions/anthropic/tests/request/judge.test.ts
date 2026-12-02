import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { anthropic } from '../../src/index';
import { judge } from '../../src/request/judge';
import captured from '../usage/fixtures/anthropic-message.captured.json';

describe('judge', () => {
  test('asks its small model one question under the proxy token, in a body the proxy admits', () => {
    const asked = judge.request({
      prompt: 'Is it safe?',
      token: 'judge-token',
      maximumTokens: 400,
    });
    const call = anthropic.calls.get(asked.path);
    expect(asked.headers).toEqual({
      'x-api-key': 'judge-token',
      'anthropic-version': '2023-06-01',
    });
    expect(JSON.parse(asked.body)).toEqual({
      model: judge.model,
      max_tokens: 400,
      messages: [{ role: 'user', content: 'Is it safe?' }],
    });
    expect([call?.metered, call?.body.safeParse(JSON.parse(asked.body)).success]).toEqual([
      true,
      true,
    ]);
  });

  test('reads the text of a captured answer, joined, and nothing from any other', () => {
    const text = z
      .object({ content: z.array(z.object({ text: z.string() })) })
      .parse(captured)
      .content.map((part) => part.text)
      .join('');
    const parts = [
      { type: 'text', text: '{"verdict":' },
      { type: 'thinking', text: 'It only reads.' },
      { type: 'text', text: '"clear"}' },
    ];
    expect([
      judge.read(captured),
      judge.read({ content: parts }),
      judge.read({ content: [] }),
      judge.read({ nothing: true }),
      judge.read('clear'),
    ]).toEqual([text, '{"verdict":"clear"}', undefined, undefined, undefined]);
  });
});
