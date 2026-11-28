import { describe, expect, test } from 'bun:test';
import { fingerprint, template } from '../../src/logs/fingerprint';
import { untrusted } from '../../src/sources/fence';
import type { LogEntry } from '../../src/logs/entry';

/**
 * Builds a log entry around a text.
 * @param text The line.
 * @param service The service it came from.
 * @returns The entry.
 */
function entry(text: string, service = 'api'): LogEntry {
  return {
    source: 'docker',
    service,
    timestamp: '2026-11-28T05:00:00.000Z',
    severity: 'error',
    text: untrusted(text),
    labels: {},
  };
}

describe('template', () => {
  test.each([
    ['2026-11-28T05:00:00.123456789Z failed', '<time> failed'],
    ['user 42 not found', 'user <number> not found'],
    ['request 3f2b1c9e-8a7d-4e6f-9b0a-1c2d3e4f5a6b failed', 'request <uuid> failed'],
    ['peer 10.0.12.7:5432 refused', 'peer <ip> refused'],
    ['commit 9f86d081884c7d65 missing', 'commit <hex> missing'],
    ['key "alpha beta" is unknown', 'key <string> is unknown'],
    ["can't open 'cache.db'", "can't open <string>"],
    ['a   b\t c', 'a b c'],
    ['first line\nsecond line', 'first line'],
    ['deadline exceeded', 'deadline exceeded'],
  ])('turns %p into %p', (text, expected) => {
    expect(template(text)).toBe(expected);
  });

  test('caps a long template', () => {
    expect(Array.from(template('x'.repeat(5000))).length).toBe(300);
  });
});

describe('fingerprint', () => {
  test.each([
    ['user 42 not found', 'user 7 not found'],
    [
      'request 3f2b1c9e-8a7d-4e6f-9b0a-1c2d3e4f5a6b failed after 120 ms',
      'request 0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d failed after 3 ms',
    ],
    ['peer 10.0.12.7:5432 refused', 'peer 192.168.1.20:6379 refused'],
    [
      '2026-11-28T05:00:00Z timeout on job 9f86d081',
      '2026-11-27T01:02:03.4Z timeout on job abc12345',
    ],
    ['key "alpha" is unknown', 'key "beta gamma" is unknown'],
    ['boom\n  at a.ts:1', 'boom\n  at b.ts:99'],
    ['a  b', 'a b'],
  ])('gives %p and %p the same fingerprint', (left, right) => {
    expect(fingerprint(entry(left))).toBe(fingerprint(entry(right)));
  });

  test.each([
    ['user 42 not found', 'order 42 not found'],
    ['connection refused', 'connection reset'],
    ['TypeError: x is undefined', 'RangeError: x is undefined'],
  ])('gives %p and %p different fingerprints', (left, right) => {
    expect(fingerprint(entry(left))).not.toBe(fingerprint(entry(right)));
  });

  test('tells the same text from two services apart', () => {
    expect(fingerprint(entry('boom', 'api'))).not.toBe(fingerprint(entry('boom', 'worker')));
  });

  test('is sixteen hex characters and stable', () => {
    const found = fingerprint(entry('boom'));
    expect(found).toMatch(/^[0-9a-f]{16}$/);
    expect(fingerprint(entry('boom'))).toBe(found);
  });
});
