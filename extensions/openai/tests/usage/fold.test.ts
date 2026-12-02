import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { emptyUsage, usageMeter } from '@edgar/runtime';
import { openai } from '../../src/index';

const read = (name: string): Promise<string> =>
  readFile(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
const stream = await read('openai-responses.captured.sse');

/**
 * Reads a whole body with the provider's usage fold, as the proxy's meter does.
 * @param body The upstream body.
 * @returns The usage.
 */
function usageOf(body: string) {
  const meter = usageMeter(openai.usage, Number.MAX_SAFE_INTEGER);
  meter.push(new TextEncoder().encode(body));
  return meter.usage();
}

describe('openai usage', () => {
  test('a captured stream is read from response.completed, with the dated model', () => {
    expect(usageOf(stream)).toEqual({
      model: 'gpt-5.4-nano-2026-03-17',
      inputTokens: 12,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      complete: true,
    });
  });

  test('cached and written input is taken out of input', () => {
    const body = JSON.stringify({
      object: 'response',
      model: 'gpt-5.5',
      usage: {
        input_tokens: 2000,
        input_tokens_details: { cached_tokens: 1500, cache_write_tokens: 300 },
        output_tokens: 40,
      },
    });
    expect(usageOf(body)).toMatchObject({
      inputTokens: 200,
      cacheReadTokens: 1500,
      cacheWriteTokens: 300,
    });
  });

  test('a stream that ends with no final usage is incomplete', () => {
    expect(usageOf(stream.slice(0, stream.indexOf('event: response.completed'))).complete).toBe(
      false,
    );
  });

  test('a captured error body counts nothing', async () => {
    expect(usageOf(await read('openai-401.captured.json'))).toEqual(emptyUsage);
  });

  test('reaches api.openai.com under /openai, with its clients on /openai/v1 and no subscription variable', () => {
    expect([openai.id, openai.host, openai.prefix, openai.base]).toEqual([
      'openai',
      'api.openai.com',
      '/openai',
      '/openai/v1',
    ]);
    expect(openai.variables).toEqual({
      baseUrl: 'OPENAI_BASE_URL',
      apiKey: 'OPENAI_API_KEY',
      subscriptions: [],
    });
  });
});
