import { createHash } from 'node:crypto';
import { bareName, type FeedItem, type Placement } from '@edgar/core';
import { openParts, testItem, type Failing, type Resource, type Test } from './item';

/** The most items the position remembers, and the longest id of one, so it stays well within 16 KiB. */
export const raisedLimit = 80;
export const raisedCharacters = 150;

/** The mark of a test the first sweep stored as history: the resources that fail it are not known. */
const history = '';

/** The mark of an item raised before its resources were read. */
const unread = 'unread';

/** The mark of a test that keeps failing and was read without raising anything. */
const none = 'none';

/** The open items the position remembers, the one read longest ago first: each id, with the mark of the resources it was raised with. */
export type Raised = ReadonlyMap<string, string>;

/** A test an item may come from: its item state, and whether it flipped in this sweep or keeps failing. */
export interface Changed {
  readonly test: Test;
  readonly state: FeedItem['state'];
  readonly flipped: boolean;
}

/** What one poll's items are made with: whether the sweep is the first, the items remembered, how resources route, and the time of the poll. */
export interface Sweep {
  readonly history: boolean;
  readonly raised: Raised;
  readonly placement: Placement;
  readonly at: string;
}

/** The items of one poll page, and the open items the position then remembers. */
export interface Made {
  readonly items: readonly FeedItem[];
  readonly raised: Raised;
}

/**
 * Tells whether a remembered item is a test's own, or the part of it one project has.
 * @param id The item's id.
 * @param test The test.
 * @returns True when it is of that test.
 */
function ofTest(id: string, test: Test): boolean {
  return id === test.id || id.startsWith(`${test.id}:`);
}

/**
 * Tells whether a mark is of an item a poll raised, so it may hold work.
 * @param mark The mark.
 * @returns True when the item was raised.
 */
function isOpen(mark: string | undefined): boolean {
  return mark !== undefined && mark !== history && mark !== none;
}

/**
 * Names a failing resource as its later records do too: its name without a tag or digest, its pull request number kept, and the asset it is in.
 * @param resource The resource.
 * @returns The name.
 */
function lastingName({ displayName, place }: Resource): string {
  const [pull = ''] = /#\d+$/.exec(displayName.trim()) ?? [];
  return JSON.stringify([
    place === undefined ? '' : bareName(place.asset),
    `${bareName(displayName)}${pull}`,
  ]);
}

/**
 * Marks the resources failing an item, so a later poll sees that they changed.
 * @param failing The resources.
 * @returns Eight hexadecimal digits, the same in any order.
 */
function markOf(failing: Failing): string {
  const names = [...new Set(failing.entities.map(lastingName))].toSorted();
  return createHash('sha256').update(names.join('\n')).digest('hex').slice(0, 8);
}

/**
 * Remembers items after the others, so the one read longest ago is read first, and forgets others.
 * @param raised The items remembered.
 * @param forgotten The ids forgotten.
 * @param read The items read, with their marks.
 * @returns What is remembered then.
 */
function remembered(
  raised: Raised,
  forgotten: readonly string[],
  read: readonly (readonly [string, string])[],
): Raised {
  const moved = new Set([...forgotten, ...read.map(([id]) => id)]);
  return new Map(
    [...raised].filter(([id]) => !moved.has(id)).concat(read.map((each) => [...each])),
  );
}

/**
 * Tells whether an item the position does not know may be raised from a test that keeps failing: only when it can be remembered, or every sweep would raise it again.
 * @param raised The items remembered.
 * @param id The item's id.
 * @returns True when there is room.
 */
export function fits(raised: Raised, id: string): boolean {
  return raised.size < raisedLimit && id.length <= raisedCharacters;
}

/**
 * Remembers that a test that keeps failing was read and raised nothing, so the others are read before it again.
 * @param test The test.
 * @param raised The items remembered.
 * @returns What is remembered then.
 */
export function passed(test: Test, raised: Raised): Raised {
  const own = [...raised].filter(([id]) => ofTest(id, test));
  if (own.length > 0) return remembered(raised, [], own);
  return fits(raised, test.id) ? remembered(raised, [], [[test.id, none]]) : raised;
}

/**
 * Tells whether what Vanta said of a test that keeps failing is too little to act on: no resource, or one with no place while its projects have items, which closing by a guess would stop the work of.
 * @param test The test.
 * @param failing The resources read.
 * @param raised The items remembered.
 * @returns True when nothing is raised or closed.
 */
function thin(test: Test, failing: Failing, raised: Raised): boolean {
  const split = [...raised.keys()].some((id) => id.startsWith(`${test.id}:`));
  const unplaced = failing.entities.some((entity) => entity.place === undefined);
  return failing.entities.length === 0 || (split && unplaced);
}

/**
 * Builds the items of a test whose resources were not read: a flipped test opens its own item, unless it is open already, or archives it with each project's part; the first sweep stores it as history.
 * @param changed The test.
 * @param sweep What the items are made with.
 * @returns The items, and what is remembered then.
 */
export function madeUnread({ test, state }: Changed, sweep: Sweep): Made {
  const { raised, placement } = sweep;
  const own = [...raised.keys()].filter((id) => ofTest(id, test));
  const item = testItem(test, { state, failing: undefined, placement });
  if (state === 'open') {
    if (own.some((id) => isOpen(raised.get(id)))) return { items: [], raised };
    const mark = sweep.history ? history : unread;
    return { items: [item], raised: remembered(raised, [], [[test.id, mark]]) };
  }
  const parts = own.filter((id) => id !== test.id).map((id) => partClosed(test, id, sweep));
  return { items: [item, ...parts], raised: remembered(raised, own, []) };
}

/**
 * Builds the archived item of a test's remembered item.
 * @param test The test.
 * @param id The item's id.
 * @param sweep What the items are made with.
 * @param version Its version, or undefined for the test's last flip.
 * @returns The closed item.
 */
function partClosed(
  test: Test,
  id: string,
  { placement }: Pick<Sweep, 'placement'>,
  version?: string,
): FeedItem {
  const project = id === test.id ? undefined : id.slice(test.id.length + 1);
  return testItem(test, { state: 'closed', failing: undefined, placement, project, version });
}

/**
 * Builds the items of a failing test whose resources were read: an item whose resources changed opens at this poll's version, one of a test that flipped opens at the flip, one whose project has none left closes, unless more were to read; one that keeps the same resources, and what history first holds, is only remembered.
 * @param changed The test.
 * @param failing The resources failing it.
 * @param sweep What the items are made with.
 * @returns The items, and what is remembered then.
 */
export function madeRead({ test, flipped }: Changed, failing: Failing, sweep: Sweep): Made {
  const { raised, placement, at } = sweep;
  if (!flipped && thin(test, failing, raised)) return { items: [], raised: passed(test, raised) };
  const own = [...raised.keys()].filter((id) => ofTest(id, test));
  const quiet = !flipped && raised.get(test.id) === history;
  const items: FeedItem[] = [];
  const read: (readonly [string, string])[] = [];
  for (const part of openParts(test, failing, placement)) {
    const item = testItem(test, { ...part, state: 'open', placement });
    const id = String(item.upstreamId);
    const [before, mark] = [raised.get(id), markOf(part.failing)];
    if (before === undefined && !flipped && !fits(raised, id)) continue;
    const moved = before !== undefined && before !== mark && before !== history;
    const changed = moved && !failing.more;
    read.push([id, moved && failing.more ? before : mark]);
    if (quiet) continue;
    if (changed || (before === undefined && !flipped)) items.push({ ...item, version: at });
    else if (flipped) items.push(item);
  }
  const made = new Set(read.map(([id]) => id));
  const gone = failing.more || made.size === 0 ? [] : own.filter((id) => !made.has(id));
  const closed = gone.filter((id) => isOpen(raised.get(id)));
  return {
    items: [...items, ...closed.map((id) => partClosed(test, id, sweep, at))],
    raised: remembered(raised, gone, read),
  };
}
