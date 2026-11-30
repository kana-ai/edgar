import { describe, expect, test } from 'bun:test';
import {
  type Budget,
  hasLimit,
  monthNote,
  todayNote,
  todayTone,
  wholeDollars,
} from '#ui/screens/usage/index';

const BUDGET: Budget = {
  todayCents: 4120,
  todayEstimateCents: 325,
  monthCents: 184630,
  dailyLimitCents: 15000,
  monthlyLimitCents: 300000,
  runLimitCents: 1200,
  dayOfMonth: 27,
  daysInMonth: 30,
  monthEnd: 'Nov 30',
};

describe('wholeDollars', () => {
  test('rounds cents to whole dollars with separators', () => {
    expect(wholeDollars(15000)).toBe('$150');
    expect(wholeDollars(205144)).toBe('$2,051');
  });
});

describe('today', () => {
  test('is normal below 80%, a warning from 80% and bad at the limit', () => {
    expect(todayTone(BUDGET)).toBe('normal');
    expect(todayTone({ ...BUDGET, todayCents: 12000 })).toBe('warn');
    expect(todayTone({ ...BUDGET, todayCents: 15000 })).toBe('bad');
  });

  test('says the share, the estimate, the overspend or that nothing is spent', () => {
    expect(todayNote(BUDGET)).toBe('27% · $3.25 of it estimated');
    expect(todayNote({ ...BUDGET, todayEstimateCents: 0 })).toBe('27%');
    expect(todayNote({ ...BUDGET, todayCents: 15184 })).toBe('$1.84 over: working stages finished');
    expect(todayNote({ ...BUDGET, todayCents: 0 })).toBe('Nothing spent yet');
  });
});

describe('monthNote', () => {
  test("carries this month's pace to its last day", () => {
    expect(monthNote(BUDGET)).toBe('62% · on pace for $2,051 by Nov 30');
    expect(monthNote({ ...BUDGET, monthCents: 0 })).toBe('Nothing spent yet');
  });
});

describe('without limits', () => {
  const open: Budget = {
    ...BUDGET,
    dailyLimitCents: null,
    monthlyLimitCents: null,
    runLimitCents: null,
  };

  test('reads today plainly and never as a share of a limit', () => {
    expect(todayTone(open)).toBe('normal');
    expect([
      todayNote(open),
      todayNote({ ...open, todayEstimateCents: 0 }),
      todayNote({ ...open, todayCents: 0 }),
    ]).toEqual(['No daily limit · $3.25 still running', 'No daily limit', 'Nothing spent yet']);
  });

  test('carries this month to its end without a share', () => {
    expect(monthNote(open)).toBe('27 of 30 days · on pace for $2,051');
  });

  test('offers where limits change only once one is set', () => {
    expect([hasLimit(open), hasLimit({ ...open, runLimitCents: 1200 }), hasLimit(BUDGET)]).toEqual([
      false,
      true,
      true,
    ]);
  });

  test('says nothing of a limit the reader cannot see', () => {
    const hidden: Budget = { ...open, limitsHidden: true };
    expect([todayNote(hidden), todayNote({ ...hidden, todayEstimateCents: 0 })]).toEqual([
      '$3.25 still running',
      '',
    ]);
  });
});
