const DAY = 86_400_000;

/**
 * Writes the calendar day of a moment in a zone, as edgard's date queries take it.
 * @param moment The moment.
 * @param zone The IANA zone.
 * @returns The day as `YYYY-MM-DD`.
 */
export function dayOf(moment: Date, zone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, dateStyle: 'short' }).format(moment);
}

/**
 * Writes a moment as a 24-hour clock in a zone.
 * @param instant An ISO time.
 * @param zone The IANA zone.
 * @returns The clock, such as "09:05".
 */
export function clockOf(instant: string, zone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(instant));
}

/**
 * Writes when something started, as a list reads it: the clock today, Yesterday, the weekday this week, else the date.
 * @param instant An ISO time.
 * @param now The moment the page is drawn.
 * @param zone The IANA zone.
 * @returns "08:30", "Yesterday", "Tue" or "Nov 3".
 */
export function startedOf(instant: string, now: Date, zone: string): string {
  const moment = new Date(instant);
  const day = dayOf(moment, zone);
  if (day === dayOf(now, zone)) return clockOf(instant, zone);
  if (day === dayOf(new Date(now.getTime() - DAY), zone)) return 'Yesterday';
  if (now.getTime() - moment.getTime() < 6 * DAY) {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short' }).format(moment);
  }
  return new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    month: 'short',
    day: 'numeric',
  }).format(moment);
}

/**
 * Writes how long ago a moment was, in its largest whole unit.
 * @param instant An ISO time.
 * @param now The moment the page is drawn.
 * @returns "just now", "5m ago", "3h ago" or "3d ago".
 */
export function agoOf(instant: string, now: Date): string {
  const seconds = Math.floor((now.getTime() - new Date(instant).getTime()) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}
