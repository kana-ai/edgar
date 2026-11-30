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

/** "27% · $3.25 of it estimated", "$1.84 over: working stages finished", "Nothing spent yet", "No daily limit · $3.25 still running", or nothing of a limit the reader cannot see. */
export const todayNote = (b: Budget): string => {
  const limit = b.dailyLimitCents;
  if (b.todayCents === 0) return 'Nothing spent yet';
  if (limit === null) {
    const running = `${formatCents(b.todayEstimateCents)} still running`;
    if (b.limitsHidden === true) return b.todayEstimateCents === 0 ? '' : running;
    return b.todayEstimateCents === 0 ? 'No daily limit' : `No daily limit · ${running}`;
  }
  if (b.todayCents > limit) {
    return `${formatCents(b.todayCents - limit)} over: working stages finished`;
  }
  const share = `${percent(b.todayCents, limit)}%`;
  return b.todayEstimateCents === 0
    ? share
    : `${share} · ${formatCents(b.todayEstimateCents)} of it estimated`;
};

/** "62% · on pace for $2,051 by Nov 30" against a monthly limit, else "27 of 30 days · on pace for $2,051": this month's rate carried to its last day. */
export const monthNote = (b: Budget): string => {
  if (b.monthCents === 0) return 'Nothing spent yet';
  const projected = wholeDollars((b.monthCents / b.dayOfMonth) * b.daysInMonth);
  return b.monthlyLimitCents === null
    ? `${b.dayOfMonth} of ${b.daysInMonth} days · on pace for ${projected}`
    : `${percent(b.monthCents, b.monthlyLimitCents)}% · on pace for ${projected} by ${b.monthEnd}`;
};

/** Whether any money limit is set, so the page offers where limits change. */
export const hasLimit = (b: Budget): boolean =>
  b.dailyLimitCents !== null || b.monthlyLimitCents !== null || b.runLimitCents !== null;
