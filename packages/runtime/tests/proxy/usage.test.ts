import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { addUsage, emptyUsage, usageReaders } from '../../src/proxy/usage';

const fixtures = new URL('../fixtures/streams/', import.meta.url);
const read = (name: string): Promise<string> => readFile(new URL(name, fixtures), 'utf8');
const anthropicStream = await read('anthropic-messages.captured.sse');
const anthropicMessage = await read('anthropic-message.captured.json');
const openaiStream = await read('openai-responses.captured.sse');

describe('usage readers', () => {
  test('a captured Anthropic stream gives every token field from message_start plus message_delta', () => {
    expect(usageReaders.anthropic(anthropicStream)).toEqual({
      model: 'claude-haiku-5-5',
      inputTokens: 17,
      outputTokens: 4,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      complete: true,
    });
  });

  test('a captured Anthropic message gives its cache reads and writes', () => {
    expect(usageReaders.anthropic(anthropicMessage)).toEqual({
      model: 'claude-haiku-5-5',
      inputTokens: 2,
      outputTokens: 1,
      cacheReadTokens: 18050,
      cacheWriteTokens: 151,
      complete: true,
    });
  });

  test('a captured OpenAI stream is read from response.completed, with the dated model', () => {
    expect(usageReaders.openai(openaiStream)).toEqual({
      model: 'gpt-5.4-nano-2026-03-17',
      inputTokens: 12,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      complete: true,
    });
  });

  test('OpenAI cached and written input is taken out of input', () => {
    const body = JSON.stringify({
      object: 'response',
      model: 'gpt-5.5',
      usage: {
        input_tokens: 2000,
        input_tokens_details: { cached_tokens: 1500, cache_write_tokens: 300 },
        output_tokens: 40,
      },
    });
    expect(usageReaders.openai(body)).toMatchObject({
      inputTokens: 200,
      cacheReadTokens: 1500,
      cacheWriteTokens: 300,
    });
  });

  test.each([
    ['anthropic', anthropicStream.slice(0, anthropicStream.indexOf('event: message_delta'))],
    ['openai', openaiStream.slice(0, openaiStream.indexOf('event: response.completed'))],
  ] as const)('a %s stream that ends with no final usage is incomplete', (vendor, body) => {
    expect(usageReaders[vendor](body).complete).toBe(false);
  });

  test.each([
    ['anthropic', 'anthropic-401.captured.json'],
    ['anthropic', 'anthropic-400.captured.json'],
    ['openai', 'openai-401.captured.json'],
  ] as const)('a captured %s error body %s counts nothing', async (vendor, name) => {
    expect(usageReaders[vendor](await read(name))).toEqual(emptyUsage);
  });

  test('adds every field', () => {
    const one = usageReaders.anthropic(anthropicMessage);
    expect(addUsage(one, one)).toEqual({
      ...one,
      inputTokens: 4,
      outputTokens: 2,
      cacheReadTokens: 36100,
      cacheWriteTokens: 302,
    });
    expect(addUsage(emptyUsage, one)).toMatchObject({ model: 'claude-haiku-5-5', complete: false });
  });
});
