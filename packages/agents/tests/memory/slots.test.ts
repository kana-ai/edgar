import { describe, expect, test } from 'bun:test';
import { decideCapture } from '../../src/memory/slots';

const limits = { entries: 2, bytes: 100 };
const state = { revision: 3, entries: 1, bytes: 40 };

describe('decideCapture', () => {
  test('lets a capture at the current revision and within the caps go ahead', () => {
    expect(decideCapture(state, 3, 60, limits)).toBeUndefined();
  });

  test.each([
    {
      name: 'a stale revision',
      expected: 2,
      bytes: 1,
      current: state,
      code: 'error_memory_revision_conflict',
    },
    {
      name: 'one entry too many',
      expected: 3,
      bytes: 1,
      current: { ...state, entries: 2 },
      code: 'error_memory_scope_full',
    },
    {
      name: 'one byte too many',
      expected: 3,
      bytes: 61,
      current: state,
      code: 'error_memory_scope_full',
    },
  ])('refuses $name instead of trimming', ({ expected, bytes, current, code }) => {
    expect(decideCapture(current, expected, bytes, limits)).toMatchObject({ code });
  });
});
