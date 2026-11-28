import { dayOf } from '#web/library/rules/format';

const DAY = 86_400_000;

/**
 * Counts the calendar days from one day to another.
 * @param from A day as `YYYY-MM-DD`.
 * @param to A later or equal day as `YYYY-MM-DD`.
 * @returns The whole days between them.
 */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
}

/**
 * Names the day a moment fell on in the workspace's zone, as Chat groups threads and messages: Today, Yesterday, the weekday within the last week, else the date, with the year when it is not this year.
 * @param instant An ISO time.
 * @param now The moment the page is drawn.
 * @param zone The IANA zone.
 * @returns "Today", "Yesterday", "Tuesday", "Mon 17 Nov" or "Wed 31 Dec 2025".
 */
export function dayLabelOf(instant: string, now: Date, zone: string): string {
  const moment = new Date(instant);
  const [day, today] = [dayOf(moment, zone), dayOf(now, zone)];
  const ago = daysBetween(day, today);
  if (ago <= 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  if (ago < 7)
    return new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'long' }).format(moment);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: day.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric',
  })
    .format(moment)
    .replaceAll(',', '');
}

/**
 * Groups items under the day each one fell on, keeping their order; items arrive newest first or oldest first, so a day's items sit together.
 * @param items The items, in order.
 * @param instantOf When an item happened.
 * @param now The moment the page is drawn.
 * @param zone The IANA zone.
 * @returns Each day's label and items, in the items' order.
 */
export function byDay<T>(
  items: readonly T[],
  instantOf: (item: T) => string,
  now: Date,
  zone: string,
): readonly { readonly label: string; readonly items: readonly T[] }[] {
  const days: { label: string; items: T[] }[] = [];
  for (const item of items) {
    const label = dayLabelOf(instantOf(item), now, zone);
    const last = days.at(-1);
    if (last !== undefined && last.label === label) last.items.push(item);
    else days.push({ label, items: [item] });
  }
  return days;
}
