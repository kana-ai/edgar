import { inBackground, ok, type Result } from '@edgar/core';
import { read, type Database, type DatabaseFailure } from '@edgar/database';
import { sql } from 'kysely';
import type { CardName, CardNames } from '../delivery/public';
import { readNaming, type CardReader, type Names, type Naming } from './mirror';
import type { PollOptions, StoredItem } from './types';

/** The tick's readers of the cards items name, one per tracker mount. */
export type Readers = (tracker: string) => Promise<CardReader>;

/** The most cards one tick asks one tracker for; a card past it waits for the next tick, and an answer the hour already holds asks nothing, so it never counts. */
const lookupLimit = 20;

/** What a card past the tick's bound reads as: not read, so its run waits. */
const unread: CardName = { kind: 'unread' };

/**
 * Builds one tracker's reader for a tick: its card keys read now, before any transaction, and each card asked once a tick, under the tick's timeout, so a card that could not be read waits for the next tick.
 * @param names How the trackers' cards are named.
 * @param tracker The tracker mount.
 * @param options The timeout and the stop signal.
 * @returns The reader.
 */
async function readerOf(
  names: CardNames,
  tracker: string,
  options: Pick<PollOptions, 'signal' | 'timeoutSeconds'>,
): Promise<CardReader> {
  const timed = () =>
    inBackground(options.signal, AbortSignal.timeout(options.timeoutSeconds * 1000));
  const keys = await names.keys(tracker, timed());
  const cards = new Map<string, Promise<CardName>>();
  const asked = { calls: 0 };
  const ask = (key: string) => {
    const kept = names.known(tracker, key);
    if (kept !== undefined) return Promise.resolve(kept);
    if (asked.calls >= lookupLimit) return Promise.resolve(unread);
    asked.calls += 1;
    return names.card(tracker, key, timed());
  };
  const card = (key: string) => {
    const answer = cards.get(key) ?? ask(key);
    cards.set(key, answer);
    return answer;
  };
  return { tracker, keys, card };
}

/**
 * Builds a tick's readers of the cards items name, one per tracker mount, each built once.
 * @param options The card names, the timeout and the stop signal.
 * @returns The readers, or undefined when the tick reads no names.
 */
export function readersOf(
  options: Pick<PollOptions, 'cardNames' | 'signal' | 'timeoutSeconds'>,
): Readers | undefined {
  const names = options.cardNames;
  if (names === undefined) return undefined;
  const readers = new Map<string, Promise<CardReader>>();
  return (tracker) => {
    const known = readers.get(tracker) ?? readerOf(names, tracker, options);
    readers.set(tracker, known);
    return known;
  };
}

/**
 * Reads, before any transaction, the cards the items that answer requests name on each tracker.
 * @param requests The items that answer requests, their text cleaned as they are stored.
 * @param readers The tick's readers, if it reads names.
 * @param trackers The tracker mounts the items' feeds name.
 * @returns What the items name, by tracker, undefined when the tick reads no names.
 */
export async function namesOf(
  requests: readonly StoredItem[],
  readers: Readers | undefined,
  trackers: readonly string[],
): Promise<Names | undefined> {
  if (readers === undefined) return undefined;
  const names = new Map<string, Naming>();
  if (requests.length === 0) return names;
  for (const tracker of trackers)
    names.set(tracker, await readNaming(requests, await readers(tracker)));
  return names;
}

/**
 * Reads the trackers of another mount the live feeds of a mount name, in every project, so the items of a page are named for each feed they may route to.
 * @param database The typed database.
 * @param mount The polled mount.
 * @returns The tracker mounts, or the database failure.
 */
export async function mountTrackers(
  database: Database,
  mount: string,
): Promise<Result<readonly string[], DatabaseFailure>> {
  const rows = await read(database, (open) =>
    open
      .selectFrom('feeds')
      .select(sql<string | null>`settings->>'tracker'`.as('tracker'))
      .distinct()
      .where('extension', '=', mount)
      .where('archived_at', 'is', null)
      .execute(),
  );
  if (!rows.ok) return rows;
  const named = rows.value.flatMap((row) => (row.tracker === null ? [] : [row.tracker]));
  return ok(named.filter((tracker) => tracker !== 'none' && tracker !== mount));
}
