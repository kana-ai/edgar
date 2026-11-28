/** One place in a pager: a page number, or a gap standing for the pages left out. */
export type PageItem = number | 'gap';

/** Up to this many pages show every number; more show the first, the last and those around the current one. */
const ALL_SHOWN = 7;

/**
 * Lists what a pager shows: every page when there are few, else always seven places with the first and last pages, the current page and its neighbours, and a gap for each run left out.
 * @param current The page on screen, from 1.
 * @param count How many pages there are.
 * @returns The places in order, e.g. [1, 'gap', 4, 5, 6, 'gap', 12].
 */
export function pageItems(current: number, count: number): readonly PageItem[] {
  if (count <= ALL_SHOWN) return Array.from({ length: count }, (_unused, index) => index + 1);
  if (current <= 4) return [1, 2, 3, 4, 5, 'gap', count];
  if (current >= count - 3) return [1, 'gap', count - 4, count - 3, count - 2, count - 1, count];
  return [1, 'gap', current - 1, current, current + 1, 'gap', count];
}

/**
 * Counts the pages a list needs; an empty list still has its one page.
 * @param total How many rows the list holds.
 * @param size How many rows a page shows.
 * @returns The page count, at least 1.
 */
export function pageCount(total: number, size: number): number {
  return Math.max(1, Math.ceil(total / size));
}

/**
 * Says which rows a page shows, as the pager reads it.
 * @param page The page, from 1.
 * @param size How many rows a page shows.
 * @param total How many rows the list holds.
 * @param noun What the rows are, e.g. "runs".
 * @returns "1–50 of 312 runs", or "0 runs" for an empty list.
 */
export function rangeOf(page: number, size: number, total: number, noun: string): string {
  if (total === 0) return `0 ${noun}`;
  const from = Math.min((page - 1) * size + 1, total);
  const to = Math.min(page * size, total);
  return `${from.toLocaleString('en-US')}–${to.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} ${noun}`;
}
