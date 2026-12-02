import type { Seen, Withheld } from '../program/shapes';

/** Why a page has no picture: what the program said, or that its text holds what looks like a credential. */
export type Reason = Withheld | 'credential';

/** A page as one look saw it. */
export interface Viewed extends Omit<Seen, 'withheld' | 'picture'> {
  readonly withheld: Reason | null;
}

/** One look: its pages, the pictures it may show by path, whether pages were left out, and whether the project's own server answered, true for files. */
export interface Looked {
  readonly pages: readonly Viewed[];
  readonly pictures: ReadonlyMap<string, Uint8Array>;
  readonly full: boolean;
  readonly served: boolean;
}

/** What a change did to a page: nothing, a difference two looks at the base confirm, one the base was looked at only once for, a page that differs by itself, a new page, one that had no picture before, one that is gone, one that lost its picture, or one with no picture in either. */
export type Outcome =
  | 'same'
  | 'changed'
  | 'unconfirmed'
  | 'unstable'
  | 'new'
  | 'drawn'
  | 'removed'
  | 'broken'
  | 'unseen';

/** One page compared, with its pictures and what the look at the change said of it. */
export interface Compared extends Omit<Viewed, 'path'> {
  readonly path: string;
  readonly outcome: Outcome;
  readonly before: Uint8Array | undefined;
  readonly after: Uint8Array | undefined;
}

/**
 * Tells whether two pictures hold the same bytes.
 * @param left One picture.
 * @param right The other.
 * @returns True when they do.
 */
function alike(left: Uint8Array, right: Uint8Array): boolean {
  return Buffer.compare(left, right) === 0;
}

/**
 * Says what a difference between two pictures means.
 * @param path The page.
 * @param before Its picture on the base.
 * @param again The second look at the base, if there was one.
 * @returns The outcome.
 */
function difference(path: string, before: Uint8Array, again: Looked | undefined): Outcome {
  const second = again?.pictures.get(path);
  if (second !== undefined) return alike(before, second) ? 'changed' : 'unstable';
  return again?.pages.some((page) => page.path === path) === true ? 'unstable' : 'unconfirmed';
}

/**
 * Tells a page that is not there from one that could not be shown.
 * @param page The page, if a look saw it.
 * @returns True when it answered that it is not there, or was not seen.
 */
function absent(page: Viewed | undefined): boolean {
  return page === undefined || page.status === 404;
}

/** One page in both looks. */
interface Pair {
  readonly path: string;
  readonly was: Viewed | undefined;
  readonly is: Viewed | undefined;
  readonly before: Uint8Array | undefined;
  readonly after: Uint8Array | undefined;
}

/**
 * Says what the change did to one page.
 * @param pair The page in both looks.
 * @param again The second look at the base, if there was one.
 * @returns The outcome, or undefined when there is nothing to say.
 */
function outcomeOf(pair: Pair, again: Looked | undefined): Outcome | undefined {
  const { path, was, is, before, after } = pair;
  if (before !== undefined && after !== undefined)
    return alike(before, after) ? 'same' : difference(path, before, again);
  if (after !== undefined) return absent(was) ? 'new' : 'drawn';
  if (before !== undefined) return absent(is) ? 'removed' : 'broken';
  return absent(was) && absent(is) ? undefined : 'unseen';
}

/**
 * Compares the looks at the base and at the change, page by page: those that are shown first, in their order, then the others by path. A page only one look saw is never called new or removed when the other left pages out.
 * @param base The first look at the base.
 * @param change The look at the change.
 * @param again The second look at the base, if there was one.
 * @param first The paths of the pages that are shown first.
 * @returns The pages there is something to say of.
 */
export function compared(
  base: Looked,
  change: Looked,
  again: Looked | undefined,
  first: readonly string[],
): Compared[] {
  const old = new Map(base.pages.map((page) => [page.path, page]));
  const young = new Map(change.pages.map((page) => [page.path, page]));
  const places = new Map(first.map((path, index) => [path, index]));
  const rank = (path: string): number => places.get(path) ?? first.length;
  const paths = [...new Set([...old.keys(), ...young.keys()])].toSorted(
    (left, right) => rank(left) - rank(right) || (left < right ? -1 : 1),
  );
  return paths.flatMap((path): Compared[] => {
    const was = old.get(path);
    const is = young.get(path);
    if ((was === undefined && base.full) || (is === undefined && change.full)) return [];
    const seen = is ?? was;
    if (seen === undefined) return [];
    const before = base.pictures.get(path);
    const after = change.pictures.get(path);
    const outcome = outcomeOf({ path, was, is, before, after }, again);
    return outcome === undefined ? [] : [{ ...seen, outcome, before, after }];
  });
}
