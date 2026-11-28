import { formatCents, type MeterTone } from '#ui/data-display/index';
import type { Budget } from './types';

const WHOLE = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

/** Cents to whole dollars: 15000 → "$150", 205140 → "$2,051". */
export const wholeDollars = (cents: number): string => WHOLE.format(Math.round(cents / 100));

/** The warning line in edgar.toml sits at 80% of the daily limit. */
const WARN_AT = 0.8;

const percent = (cents: number, limit: number): number => Math.round((cents / limit) * 100);

/** How today's meter reads against the daily limit: normal with no limit, a warning from 80% and bad at the limit. */
export const todayTone = (b: Budget): MeterTone => {
  const limit = b.dailyLimitCents;
  if (limit === null) return 'normal';
  if (b.todayCents >= limit) return 'bad';
  return b.todayCents >= limit * WARN_AT ? 'warn' : 'normal';
};

/** "27% · $3.25 of it estimated", "$1.84 over: working stages finished", "Nothing spent yet", "No daily limit set". */
export const todayNote = (b: Budget): string => {
  const limit = b.dailyLimitCents;
  if (b.todayCents === 0) return 'Nothing spent yet';
  if (limit === null) return 'No daily limit set';
  if (b.todayCents > limit) {
    return `${formatCents(b.todayCents - limit)} over: working stages finished`;
  }
  const share = `${percent(b.todayCents, limit)}%`;
  return b.todayEstimateCents === 0
    ? share
    : `${share} · ${formatCents(b.todayEstimateCents)} of it estimated`;
};

/** "62% · on pace for $2,051 by Nov 30": this month's rate carried to its last day, against the monthly limit when one is set. */
export const monthNote = (b: Budget): string => {
  if (b.monthCents === 0) return 'Nothing spent yet';
  const pace = `on pace for ${wholeDollars((b.monthCents / b.dayOfMonth) * b.daysInMonth)} by ${b.monthEnd}`;
  return b.monthlyLimitCents === null
    ? `No monthly limit set · ${pace}`
    : `${percent(b.monthCents, b.monthlyLimitCents)}% · ${pace}`;
};
