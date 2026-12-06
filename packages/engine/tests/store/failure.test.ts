import { describe, expect, test } from 'bun:test';
import { failureJson } from '../../src/store/failure';

describe('failureJson', () => {
  test('keeps the fix a person reads, and leaves the key out when the failure has none', () => {
    expect(failureJson({ kind: 'rejected', message: 'It broke.', fix: 'Retry it.' })).toEqual({
      code: null,
      kind: 'rejected',
      message: 'It broke.',
      fix: 'Retry it.',
      retry: null,
      progress: null,
    });
    expect(failureJson({ kind: 'internal' })).toEqual({
      code: null,
      kind: 'internal',
      message: null,
      retry: null,
      progress: null,
    });
  });
});
