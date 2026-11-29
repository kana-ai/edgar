import { describe, expect, test } from 'bun:test';
import { modelOf } from '../../src/definitions/names';

describe('modelOf', () => {
  test('turns the opus, sonnet, fable and haiku aliases into the ids the CLI sends, and keeps any other model as it is', () => {
    expect(['opus', 'sonnet', 'fable', 'haiku', 'claude-opus-5-5', 'gpt-5.5'].map(modelOf)).toEqual(
      [
        'claude-opus-5-5',
        'claude-sonnet-5-5',
        'claude-fable-5-2',
        'claude-haiku-5-5',
        'claude-opus-5-5',
        'gpt-5.5',
      ],
    );
  });
});
