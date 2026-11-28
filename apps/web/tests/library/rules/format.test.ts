import { describe, expect, test } from 'bun:test';
import { agoOf, clockOf, startedOf } from '#web/library/rules/format';
import { now } from '#tests/fixtures/runs';

describe('clockOf', () => {
  test('writes the time in the given zone', () => {
    expect(clockOf('2026-11-28T09:05:00Z', 'UTC')).toBe('09:05');
    expect(clockOf('2026-11-28T09:05:00Z', 'Europe/Paris')).toBe('10:05');
  });
});

describe('startedOf', () => {
  test('says the clock today, Yesterday, the weekday this week, and the date before', () => {
    expect(startedOf('2026-11-28T08:30:00Z', now, 'UTC')).toBe('08:30');
    expect(startedOf('2026-11-27T08:30:00Z', now, 'UTC')).toBe('Yesterday');
    expect(startedOf('2026-11-24T08:30:00Z', now, 'UTC')).toBe('Tue');
    expect(startedOf('2026-11-03T08:30:00Z', now, 'UTC')).toBe('Nov 3');
  });
});

describe('agoOf', () => {
  test('rounds down to the largest unit', () => {
    expect(agoOf('2026-11-28T09:59:30Z', now)).toBe('just now');
    expect(agoOf('2026-11-28T09:55:00Z', now)).toBe('5m ago');
    expect(agoOf('2026-11-28T07:00:00Z', now)).toBe('3h ago');
    expect(agoOf('2026-11-25T10:00:00Z', now)).toBe('3d ago');
  });

  test('a time after now reads as just now', () => {
    expect(agoOf('2026-11-28T10:05:00Z', now)).toBe('just now');
  });
});
