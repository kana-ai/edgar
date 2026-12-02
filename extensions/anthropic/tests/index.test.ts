import { modelOf } from '@edgar/runtime';
import { describe, expect, test } from 'bun:test';
import { anthropic } from '../src/index';

describe('anthropic model names', () => {
  test('turn opus, sonnet, fable and haiku into the ids the clients send', () => {
    const models = ['opus', 'sonnet', 'fable', 'haiku', 'claude-opus-5-5', 'gpt-5.5'];
    expect(models.map((model) => modelOf(model, [anthropic]))).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-fable-5-2',
      'claude-haiku-5-5',
      'claude-opus-5-5',
      'gpt-5.5',
    ]);
  });
});
