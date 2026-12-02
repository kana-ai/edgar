import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { emptyUsage, usageMeter } from '@edgar/runtime';
import { anthropic } from '../../src/index';

const read = (name: string): Promise<string> =>
  readFile(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
const stream = await read('anthropic-messages.captured.sse');
const message = await read('anthropic-message.captured.json');

/**
 * Reads a whole body with the provider's usage fold, as the proxy's meter does.
 * @param body The upstream body.
 * @returns The usage.
 */
function usageOf(body: string) {
  const meter = usageMeter(anthropic.usage, Number.MAX_SAFE_INTEGER);
  meter.push(new TextEncoder().encode(body));
  return meter.usage();
}

describe('anthropic usage', () => {
  test('a captured stream gives every token field from message_start plus message_delta', () => {
    expect(usageOf(stream)).toEqual({
      model: 'claude-haiku-5-5',
      inputTokens: 17,
      outputTokens: 4,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      complete: true,
    });
  });

  test('a captured message gives its cache reads and writes', () => {
    expect(usageOf(message)).toEqual({
      model: 'claude-haiku-5-5',
      inputTokens: 2,
      outputTokens: 1,
      cacheReadTokens: 18050,
      cacheWriteTokens: 151,
      complete: true,
    });
  });

  test('a stream that ends with no final usage is incomplete', () => {
    expect(usageOf(stream.slice(0, stream.indexOf('event: message_delta'))).complete).toBe(false);
  });

  test.each(['anthropic-401.captured.json', 'anthropic-400.captured.json'])(
    'a captured error body %s counts nothing',
    async (name) => {
      expect(usageOf(await read(name))).toEqual(emptyUsage);
    },
  );

  test('reaches api.anthropic.com under /anthropic with the Anthropic variables and Claude subscription tokens', () => {
    expect([anthropic.id, anthropic.host, anthropic.prefix, anthropic.base]).toEqual([
      'anthropic',
      'api.anthropic.com',
      '/anthropic',
      '/anthropic',
    ]);
    expect(anthropic.variables).toEqual({
      baseUrl: 'ANTHROPIC_BASE_URL',
      apiKey: 'ANTHROPIC_API_KEY',
      subscriptions: ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKENS'],
    });
  });
});
