import {
  cardIdOf,
  readable,
  type FoundCard,
  type Notice,
  type NoticeCard,
  type UpstreamId,
} from '@edgar/core';
import { z } from 'zod';
import type { CardName } from '../delivery/public';

/** A run's settings as far as its tracker card goes: the tracker mount, the card Edgar filed there for an item that is no card on it, if it did, and whether its card waits for a later tick to tell whether its item names one. */
const RunCard = z.object({
  tracker: z.string().min(1),
  card: z.string().min(1).optional(),
  held: z.literal(true).optional(),
});

/** The card filed for a run's item, as the run's settings keep it. */
const Filed = z.object({ key: z.string().min(1), url: z.string().min(1) });

/** A run's settings as far as its notices go: the mount a machine-written item came from, and the card filed for it once it is filed. */
const RunNamed = z.object({ source: z.string().min(1).optional(), filed: Filed.optional() });

/** The tracker a feed names when it writes back nowhere. */
const noTracker = 'none';

/** The longest title a filed card takes. */
const titleLength = 200;

/** The longest text a filed card takes, as `CardRequest` allows. */
const bodyLength = 60_000;

/** The card a run writes to for an item that is no card on its feed's tracker: the tracker mount, the id the card is filed under, and the card as the owed `file` write stores it, or, for a card the item names that the tracker already holds, that card, by its id, with nothing to file. */
export type Mirror =
  | {
      readonly tracker: string;
      readonly id: UpstreamId;
      readonly desired: string;
      readonly named?: undefined;
    }
  | {
      readonly tracker: string;
      readonly id: UpstreamId;
      readonly desired?: undefined;
      readonly named: FoundCard;
    };

/**
 * Finds the card a run writes back to on its tracker: the card filed for it, else its own item; none when the run writes back nowhere, or while its card waits to be named or filed, since its own item is no card there.
 * @param settings The run's settings.
 * @param ticket The run's own item, if it has one.
 * @returns The tracker mount and the card, or undefined.
 */
export function trackerCard(
  settings: unknown,
  ticket: string | null,
): { readonly extension: string; readonly target: string } | undefined {
  const read = RunCard.safeParse(settings);
  if (!read.success || read.data.tracker === noTracker) return undefined;
  if (read.data.card === undefined && read.data.held === true) return undefined;
  const target = read.data.card ?? ticket;
  return target === null ? undefined : { extension: read.data.tracker, target };
}

/** A feed as filing reads it: its mount and that mount's extension kind, its tracker and the tracker mount's kind when known, and the label its feeder sets. */
export interface FilingFeed {
  readonly mount: string;
  readonly kind: string;
  readonly tracker: string;
  readonly trackerKind: string | undefined;
  readonly label?: string | undefined;
}

/**
 * Tells whether an item is no card on its feed's tracker, so its run files one there: the tracker is another mount, and either a machine wrote the item, or the tracker is another kind of system than the feeder's, such as a GitHub issue or an application report filed on a board; a person's item read through one mount of a system and written back through another mount of the same system is already a card there.
 * shortcut: a tracker mount whose kind is not known files only machine-written items; pass every mount's kind when a caller builds the poll options.
 * @param feed The feed.
 * @param machine Whether a machine wrote the item.
 * @returns True when the run files a card.
 */
function filesCard(feed: FilingFeed, machine: boolean): boolean {
  if (feed.tracker === noTracker || feed.tracker === feed.mount) return false;
  return machine || (feed.trackerKind !== undefined && feed.trackerKind !== feed.kind);
}

/**
 * Cuts a filed card's text to what the card takes: at the last whole line that fits, with a closing line saying the rest of the item is in EDGAR and naming the item's link.
 * @param text The card's text.
 * @param url The item's link.
 * @returns The text, or its head with the closing line.
 */
function cardText(text: string, url: string): string {
  if (text.length <= bodyLength) return text;
  const rest = `\n\nThe rest of this item is in EDGAR: ${url}`;
  const head = text.slice(0, bodyLength - rest.length + 1);
  return `${head.slice(0, Math.max(head.lastIndexOf('\n'), 0))}${rest}`;
}

/**
 * Builds the text of the card filed for an item: a line naming the mount it came from with its link, then the item's whole text as `readable` leaves it, cut as `cardText` cuts it; filing and refreshing a filed card's text both build it here.
 * @param mount The mount the item came from.
 * @param item The item's text and link.
 * @returns The card's text.
 */
export function cardBody(
  mount: string,
  item: { readonly body: string; readonly url: string },
): string {
  const lead = `EDGAR is working on this item from ${mount}: ${item.url}`;
  const text = readable(item.body);
  return cardText(text.trim() === '' ? lead : `${lead}\n\n${text}`, item.url);
}

/**
 * Plans the card a run files on its feed's tracker when its item is no card there, as filesCard decides: a scanner finding, a log incident, an issue, a report from an application or a pull request handed over for review, as earlier versions filed each finding; the card carries the item's title and the text `cardBody` builds, and wears the feeder's label; its filing records it, which keeps it from waking a run of its own, so its text carries no hidden marker. An item that names a card the tracker holds, such as a pull request whose title names ENG-412, uses that card, and nothing is filed.
 * @param feed The feed.
 * @param item The item's title, text, link, whether a machine wrote it, and the card it names on the tracker, if any, or `held` while that could not be read.
 * @param key The card's key: the run's project and the trigger key of the item's card.
 * @returns The card, `held` when the run files one only once a later tick tells whether its item names one, or undefined when the run writes back to its own item or nowhere.
 */
export function mirrorOf(
  feed: FilingFeed,
  item: {
    readonly title: string;
    readonly body: string;
    readonly url: string;
    readonly machine: boolean;
    readonly named?: FoundCard | 'held' | undefined;
  },
  key: string,
): Mirror | 'held' | undefined {
  if (!filesCard(feed, item.machine)) return undefined;
  if (item.named === 'held') return 'held';
  if (item.named !== undefined)
    return { tracker: feed.tracker, id: item.named.id, named: item.named };
  const title = item.title.trim().slice(0, titleLength) || `An item from ${feed.mount}`;
  const body = cardBody(feed.mount, item);
  const labels = feed.label === undefined ? {} : { labels: [feed.label] };
  return {
    tracker: feed.tracker,
    id: cardIdOf(key),
    desired: JSON.stringify({ key, title, body, ...labels }),
  };
}

/**
 * Finds the card an item names on its feed's tracker by key, such as ENG-412: the first key of the tracker's own prefixes in its title, then in its branch, read in capitals since a branch is often written in small letters, then in its text only when the text names exactly one, since a description often mentions other cards.
 * @param item The item's title, branch, if it has one, and text.
 * @param keys The pattern of the tracker's card keys, or undefined when it declares none.
 * @returns The key, or undefined when the item names none.
 */
export function namedKey(
  item: { readonly title: string; readonly branch?: string | undefined; readonly body: string },
  keys: RegExp | undefined,
): string | undefined {
  if (keys === undefined) return undefined;
  const texts = [item.title, item.branch?.toUpperCase() ?? ''];
  const first = texts.map((text) => keys.exec(text)?.[0]).find((found) => found !== undefined);
  if (first !== undefined) return first;
  const named = new Set(item.body.match(new RegExp(keys.source, 'g')));
  return named.size === 1 ? [...named][0] : undefined;
}

/** What a tick knows of the cards that items answering requests name on a feed's tracker, read before any transaction: the pattern of the tracker's card keys, `unread` when they could not be read, undefined when the tracker names no card by key; and each key named as the tracker answered it. */
export interface Naming {
  readonly keys: RegExp | 'unread' | undefined;
  readonly cards: ReadonlyMap<string, CardName>;
}

/** What a tick read of the cards items name, by tracker mount. */
export type Names = ReadonlyMap<string, Naming>;

/** The naming of a tracker the tick did not read: every item that answers requests waits. */
const unread: Naming = { keys: 'unread', cards: new Map() };

/**
 * Finds what a tick read of the cards items name on a tracker.
 * @param names What the tick read, undefined when it reads no names.
 * @param tracker The tracker mount.
 * @returns The tracker's naming, `unread` when the tick reads names but not this tracker's, or undefined when the tick reads none.
 */
export function trackerNaming(names: Names | undefined, tracker: string): Naming | undefined {
  return names === undefined ? undefined : (names.get(tracker) ?? unread);
}

/** How one tick names the cards of a feed's tracker: the tracker mount, its key pattern as `Naming` holds it, and the card a key names, each asked of the tracker on its own. */
export interface CardReader {
  readonly tracker: string;
  readonly keys: Naming['keys'];
  readonly card: (key: string) => Promise<CardName>;
}

/** An item's text a card is named in. */
type NamingText = Parameters<typeof namedKey>[0];

/**
 * Reads, outside any transaction, the card each item names on the reader's tracker, each key asked once.
 * @param items The items that answer requests, their text cleaned as they are stored.
 * @param reader The tick's reader.
 * @returns What the items name.
 */
export async function readNaming(
  items: readonly NamingText[],
  reader: CardReader,
): Promise<Naming> {
  const cards = new Map<string, CardName>();
  const { keys } = reader;
  if (!(keys instanceof RegExp)) return { keys, cards };
  for (const item of items) {
    const key = namedKey(item, keys);
    if (key !== undefined && !cards.has(key)) cards.set(key, await reader.card(key));
  }
  return { keys, cards };
}

/**
 * Tells which card an item that answers requests names: none, so its run files its own, when it names no key or the tracker has no such card; the card; or `held` when the keys or the card could not be read, so its run starts with no card and a later tick names or files it, never filing one the item may name.
 * @param item The item's text.
 * @param naming What the tick read, undefined when the feed's tracker names no card by key.
 * @returns The card, `held`, or undefined.
 */
export function cardNamed(
  item: NamingText,
  naming: Naming | undefined,
): FoundCard | 'held' | undefined {
  if (naming?.keys === undefined) return undefined;
  if (naming.keys === 'unread') return 'held';
  const key = namedKey(item, naming.keys);
  if (key === undefined) return undefined;
  const card = naming.cards.get(key);
  if (card === undefined || card.kind === 'unread') return 'held';
  return card.kind === 'found' ? { id: card.id, key: card.key, url: card.url } : undefined;
}

/** Each field of a run's settings that naming reads, read on its own, so one that cannot be read leaves the others. */
const Named = {
  source: z.object({ source: z.string().min(1).optional() }),
  filed: z.object({ filed: Filed }),
  tracker: z.object({ tracker: z.string().min(1) }),
};

/** How a run names cards to people: the card filed for its own item once the tracker filed it, whether a machine wrote its items, such as a scanner finding or a log incident, the mount its item came from, and the tracker mount its filed card is on and its comments go to, each mount when known. */
export interface CardNaming {
  readonly filed: { readonly key: string; readonly url: string } | undefined;
  readonly machine: boolean;
  readonly from: string | undefined;
  readonly tracker: string | undefined;
}

/** What a person is shown of a card: its short key and its link, each only when it may be shown; with neither, the card is named by its title. */
export interface NamedCard {
  readonly key: string | undefined;
  readonly url: string | undefined;
}

/** Where text that names a card goes: `internal`, such as a notice to the team or the web console, or the mount it is posted to, unknown when it cannot be read. */
export type CardDestination = 'internal' | { readonly mount: string | undefined };

/**
 * Reads how a run names cards from its settings and the mount of the feed its item came from: the card filed for its item, whether a machine wrote the item, which the run's start records as the item's source, and its tracker. Each field is read on its own.
 * shortcut: a source that cannot be read counts as a machine's item, so nothing links its raw item; read the item's author again if such settings ever need its link.
 * @param settings The run's settings.
 * @param from The mount of the feed the run's item came from, when known.
 * @returns How the run names cards.
 */
export function namingOf(settings: unknown, from: string | undefined): CardNaming {
  const source = Named.source.safeParse(settings);
  return {
    filed: Named.filed.safeParse(settings).data?.filed,
    machine: !source.success || source.data.source !== undefined,
    from,
    tracker: Named.tracker.safeParse(settings).data?.tracker,
  };
}

/** A card named by its title alone. */
const titleOnly: NamedCard = { key: undefined, url: undefined };

/**
 * Names a card to a person by the one rule every text that names a run's card follows: the card filed for the run, when there is one; else the card itself, its key and link, when a person wrote it; else no key and no link, since a machine finding's own link, such as a log query, may cover a whole project and names no card. Text posted to a mount shows the key and link only when the card lives on that mount, the filed card's tracker or else the mount its item came from, so a private card is never named on a public issue; text kept inside, such as a notice, shows them wherever the card lives. A card a run carries beside its own, such as another finding of its batch, has no filed card of its own.
 * @param naming How the card's run names cards.
 * @param item The card's own key, when it has one, and link.
 * @param to Where the text goes.
 * @returns The key and link to show, each when it may be shown.
 */
export function namedCard(
  naming: CardNaming,
  item: { readonly key?: string | undefined; readonly url: string | undefined },
  to: CardDestination,
): NamedCard {
  const named = naming.filed ?? (naming.machine ? titleOnly : { key: item.key, url: item.url });
  if (to === 'internal') return named;
  const home = naming.filed === undefined ? naming.from : naming.tracker;
  return home !== undefined && home === to.mount ? named : titleOnly;
}

/**
 * Names in a run's notice its card as `namedCard` does for text kept inside, with a machine-written item's mount as the source, of the card and of a ready pull request's or a review done's headline, linked to the item through the card's finding: the filed card's key linked to it once it is filed, and before that no key and no link, only the item's title with its source and finding; a review done carries no finding, a run of a person's card on its own tracker is left as it is, and settings that cannot be read wholly keep no finding, so a machine item's raw link never goes out through them.
 * @param settings The run's settings.
 * @param notice The notice.
 * @returns The notice, naming the filed card and the source when the run has them.
 */
export function filedNotice(settings: unknown, notice: Notice): Notice {
  if (!('card' in notice) || notice.card === undefined) return notice;
  const naming = namingOf(settings, undefined);
  if (!naming.machine && naming.filed === undefined) return notice;
  const whole = RunNamed.safeParse(settings);
  const source = whole.data?.source;
  const item = notice.card;
  const review = notice.kind === 'review_done';
  const named = namedCard(naming, { key: item.id, url: item.url }, 'internal');
  const card: NoticeCard = {
    ...item,
    id: named.key,
    url: named.url,
    ...(item.url === undefined || review || !whole.success ? {} : { finding: item.url }),
    source: source ?? item.source,
  };
  if (notice.kind === 'pulls_ready' || notice.kind === 'review_done')
    return { ...notice, card, source: source ?? notice.source };
  return { ...notice, card };
}
