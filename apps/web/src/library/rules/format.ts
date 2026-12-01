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
 * Measures how far a zone's wall clock is ahead of UTC at a moment.
 * @param moment The moment, in milliseconds.
 * @param zone The IANA zone.
 * @returns The offset in milliseconds.
 */
function offsetOf(moment: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(moment);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  const wall = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
  return wall - Math.floor(moment / 1000) * 1000;
}

/**
 * Finds the moment the day of a moment began in a zone.
 * @param moment The moment.
 * @param zone The IANA zone.
 * @returns The start of that day as an ISO time.
 */
export function midnightOf(moment: Date, zone: string): string {
  const wall = Date.parse(`${dayOf(moment, zone)}T00:00:00Z`);
  const first = wall - offsetOf(wall, zone);
  return new Date(wall - offsetOf(first, zone)).toISOString();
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

/**
 * Names a zone with its offset from UTC at a moment, as General shows the default zone.
 * @param zone The IANA zone.
 * @param moment The moment, since the offset moves with daylight saving.
 * @returns "Europe/Berlin · UTC+1", or "UTC" alone.
 */
export function zoneLabelOf(zone: string, moment: Date): string {
  if (zone === 'UTC') return zone;
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
    .formatToParts(moment)
    .find((part) => part.type === 'timeZoneName')
    ?.value.replace('GMT', 'UTC');
  return offset === undefined ? zone : `${zone} · ${offset}`;
}
