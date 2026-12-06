import { describe, expect, test } from 'bun:test';
import { failureJson, longestFailureText } from '../../src/store/failure';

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

  test('cuts a long message and fix to the length a stored failure keeps', () => {
    const long = 'x'.repeat(longestFailureText + 50);
    expect(failureJson({ kind: 'rejected', message: long, fix: long })).toMatchObject({
      message: 'x'.repeat(longestFailureText),
      fix: 'x'.repeat(longestFailureText),
    });
  });
});
