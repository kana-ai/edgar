import { describe, expect, test } from 'bun:test';
import { now } from '#tests/fixtures/chat';
import { dayLabelOf } from '#web/library/services/chat/days';

describe('dayLabelOf', () => {
  test.each([
    ['2026-11-28T00:00:00.000Z', 'Today'],
    ['2026-11-28T11:59:59.000Z', 'Today'],
    ['2026-11-27T23:59:59.999Z', 'Yesterday'],
    ['2026-11-27T00:00:00.000Z', 'Yesterday'],
    ['2026-11-26T23:59:59.000Z', 'Thursday'],
    ['2026-11-22T08:00:00.000Z', 'Sunday'],
    ['2026-11-21T08:00:00.000Z', 'Sat 21 Nov'],
    ['2025-12-31T08:00:00.000Z', 'Wed 31 Dec 2025'],
  ])('names %s as %s at noon on Saturday 28 November in UTC', (instant, label) => {
    expect(dayLabelOf(instant, now, 'UTC')).toBe(label);
  });

  test('reads the calendar day in the workspace zone, not in UTC', () => {
    const lateFriday = '2026-11-27T23:30:00.000Z';
    expect(dayLabelOf(lateFriday, now, 'UTC')).toBe('Yesterday');
    expect(dayLabelOf(lateFriday, now, 'Europe/Paris')).toBe('Today');
    expect(dayLabelOf('2026-11-28T03:00:00.000Z', now, 'America/Los_Angeles')).toBe('Yesterday');
  });

  test('turns over at midnight in the zone', () => {
    const justAfter = new Date('2026-11-28T23:00:30.000Z');
    expect(dayLabelOf('2026-11-28T22:59:00.000Z', justAfter, 'Europe/Paris')).toBe('Yesterday');
    expect(dayLabelOf('2026-11-28T23:00:00.000Z', justAfter, 'Europe/Paris')).toBe('Today');
  });

  test('counts calendar days across a clock change, not 24-hour spans', () => {
    const monday = new Date('2026-10-26T08:00:00.000Z');
    expect(dayLabelOf('2026-10-25T00:30:00.000Z', monday, 'Europe/Paris')).toBe('Yesterday');
    expect(dayLabelOf('2026-10-24T22:30:00.000Z', monday, 'Europe/Paris')).toBe('Yesterday');
  });

  test('a moment a little ahead of the page clock is still today', () => {
    expect(dayLabelOf('2026-11-28T12:00:05.000Z', now, 'UTC')).toBe('Today');
  });
});
