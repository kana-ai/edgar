import { describe, expect, test } from 'bun:test';
import { dueReminder, reminderPlanOf, type ReminderPlan } from '../../src/process/reminders';

const since = new Date('2026-12-01T08:00:00Z');
const plan: ReminderPlan = { firstAfter: 60, every: 240, quiet: undefined, zone: 'UTC' };

/**
 * The time some minutes after the run started waiting.
 * @param minutes The minutes.
 * @returns The time.
 */
function after(minutes: number): Date {
  return new Date(since.getTime() + minutes * 60_000);
}

describe('reminderPlanOf', () => {
  test('makes no plan when [reminders] is absent or off', () => {
    const off = { enabled: false, first_after: '1h', every: '4h', quiet: 'off' };
    expect([reminderPlanOf(undefined, 'UTC'), reminderPlanOf(off, 'UTC')]).toEqual([
      undefined,
      undefined,
    ]);
  });

  test('reads the waits in minutes and the quiet hours in the zone', () => {
    const on = { enabled: true, first_after: '30m', every: '2h', quiet: '20:00-08:00' };
    expect(reminderPlanOf(on, 'Europe/Berlin')).toEqual({
      firstAfter: 30,
      every: 120,
      quiet: { from: 1200, to: 480 },
      zone: 'Europe/Berlin',
    });
    expect(reminderPlanOf({ ...on, quiet: 'off' }, 'UTC')?.quiet).toBeUndefined();
  });
});

describe('dueReminder', () => {
  test('is due first after first_after, then once each interval', () => {
    expect(
      [59, 60, 299, 300, 540].map((minutes) => dueReminder(since, after(minutes), plan)),
    ).toEqual([undefined, 1, 1, 2, 3]);
  });

  test('sends nothing in quiet hours that run past midnight, then only the latest due', () => {
    const quiet = { ...plan, quiet: { from: 20 * 60, to: 8 * 60 } };
    const night = new Date('2026-12-01T23:00:00Z');
    const morning = new Date('2026-12-02T08:00:00Z');
    expect([dueReminder(since, night, quiet), dueReminder(since, morning, quiet)]).toEqual([
      undefined,
      6,
    ]);
  });

  test('reads quiet hours in the workspace zone, not in UTC', () => {
    const berlin = { ...plan, quiet: { from: 20 * 60, to: 8 * 60 }, zone: 'Europe/Berlin' };
    const utcEvening = new Date('2026-12-01T19:30:00Z');
    expect([dueReminder(since, utcEvening, berlin), dueReminder(since, utcEvening, plan)]).toEqual([
      undefined,
      3,
    ]);
  });

  test('keeps quiet hours that end before midnight', () => {
    const lunch = { ...plan, quiet: { from: 12 * 60, to: 13 * 60 } };
    const noon = new Date('2026-12-01T12:30:00Z');
    const one = new Date('2026-12-01T13:00:00Z');
    expect([dueReminder(since, noon, lunch), dueReminder(since, one, lunch)]).toEqual([
      undefined,
      2,
    ]);
  });
});
