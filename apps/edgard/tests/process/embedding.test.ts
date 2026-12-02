import type { Embedder } from '@edgar/core';
import type { ModelProvider } from '@edgar/runtime';
import { describe, expect, test } from 'bun:test';
import { embedderOf } from '../../src/process/embedding';

const send = () => Promise.reject(new Error('nothing is sent'));
const keys: string[] = [];

/**
 * Builds a provider that embeds and notes the key it was given.
 * @param apiKey The variable its key is read from.
 * @returns The provider.
 */
function embedding(apiKey: string): Pick<ModelProvider, 'embedder' | 'variables'> {
  return {
    variables: { baseUrl: 'BASE', apiKey, subscriptions: [] },
    embedder: (key): Embedder => {
      keys.push(key);
      return { model: apiKey, embed: () => Promise.reject(new Error('nothing is embedded')) };
    },
  };
}

const { variables } = embedding('PLAIN_KEY');

describe('embedderOf', () => {
  test('is the first provider that embeds and has a key, built with that key', () => {
    const providers = [
      { variables },
      embedding('EMPTY_KEY'),
      embedding('A_KEY'),
      embedding('B_KEY'),
    ];
    const environment = { PLAIN_KEY: 'p', EMPTY_KEY: '', A_KEY: 'a', B_KEY: 'b' };
    expect(embedderOf(providers, environment, send)?.model).toBe('A_KEY');
    expect(keys).toEqual(['a']);
  });

  test('is none without a key or a provider that embeds, so search stays by words', () => {
    expect(embedderOf([embedding('A_KEY')], {}, send)).toBeUndefined();
    expect(embedderOf([{ variables }], { PLAIN_KEY: 'p' }, send)).toBeUndefined();
  });
});
