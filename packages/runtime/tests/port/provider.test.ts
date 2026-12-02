import { describe, expect, test } from 'bun:test';
import { modelOf } from '../../src/port/provider';
import { testProvider } from '../fixtures/provider';

describe('modelOf', () => {
  const none = testProvider('none');
  const first = testProvider('first', new Map([['small', 'first-small-1']]));
  const second = testProvider(
    'second',
    new Map([
      ['small', 'second-small-1'],
      ['large', 'second-large-1'],
    ]),
  );

  test('turns a short name into the id of the first provider that has it, and keeps any other model as it is', () => {
    const models = ['small', 'large', 'first-small-1', 'toString'];
    expect(models.map((model) => modelOf(model, [none, first, second]))).toEqual([
      'first-small-1',
      'second-large-1',
      'first-small-1',
      'toString',
    ]);
  });

  test('keeps every model as it is when no provider is mounted', () => {
    expect(modelOf('small', [])).toBe('small');
  });
});
