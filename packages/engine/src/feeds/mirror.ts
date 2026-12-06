import { cardIdOf, type Notice, type NoticeCard, type UpstreamId } from '@edgar/core';
import { z } from 'zod';

/** A run's settings as far as its tracker card goes: the tracker mount, and the card Edgar filed there for an item that is no card on it, if it did. */
const RunCard = z.object({ tracker: z.string().min(1), card: z.string().min(1).optional() });

/** A run's settings as far as its notices go: the mount a machine-written item came from, and the card filed for it once it is filed. */
const RunNamed = z.object({
  source: z.string().min(1).optional(),
  filed: z.object({ key: z.string().min(1), url: z.string().min(1) }).optional(),
});

/** The tracker a feed names when it writes back nowhere. */
const noTracker = 'none';

/** The longest title a filed card takes. */
const titleLength = 200;

/** The card a run files for an item that is no card on its feed's tracker: the tracker mount, the id the card is filed under, and the card as the owed `file` write stores it. */
export interface Mirror {
  readonly tracker: string;
  readonly id: UpstreamId;
  readonly desired: string;
}

/**
 * Finds the card a run writes back to on its tracker: the card filed for it, else its own item; none when the run writes back nowhere.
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
 * Plans the card a run files on its feed's tracker when its item is no card there, as filesCard decides: a scanner finding, a log incident, an issue or a report from an application, as earlier versions filed each finding; the card carries the item's title and link, never its body, and wears the feeder's label; its filing records it, which keeps it from waking a run of its own, so its text carries no hidden marker.
 * @param feed The feed.
 * @param item The item's title, link and whether a machine wrote it.
 * @param key The card's key: the run's project and trigger key.
 * @returns The card, or undefined when the run writes back to its own item or nowhere.
 */
export function mirrorOf(
  feed: FilingFeed,
  item: { readonly title: string; readonly url: string; readonly machine: boolean },
  key: string,
): Mirror | undefined {
  if (!filesCard(feed, item.machine)) return undefined;
  const title = item.title.trim().slice(0, titleLength) || `An item from ${feed.mount}`;
  const body = `EDGAR is working on this item from ${feed.mount}: ${item.url}`;
  const labels = feed.label === undefined ? {} : { labels: [feed.label] };
  return {
    tracker: feed.tracker,
    id: cardIdOf(key),
    desired: JSON.stringify({ key, title, body, ...labels }),
  };
}

/** How a run names cards to people: the card filed for its own item once the tracker filed it, and whether a machine wrote its items, such as a scanner finding or a log incident. */
export interface CardNaming {
  readonly filed: { readonly key: string; readonly url: string } | undefined;
  readonly machine: boolean;
}

/** What a person is shown of a card: its short key and its link, each only when it may be shown; with neither, the card is named by its title. */
export interface NamedCard {
  readonly key: string | undefined;
  readonly url: string | undefined;
}

/**
 * Reads how a run names cards from its settings: the card filed for its item, and whether a machine wrote the item, which the run's start records as the item's source.
 * shortcut: settings that cannot be read count as a machine's item with no filed card, so a card is named without a link rather than by a raw item link; read each field on its own if a run ever needs its filed card from such settings.
 * @param settings The run's settings.
 * @returns How the run names cards.
 */
export function namingOf(settings: unknown): CardNaming {
  const read = RunNamed.safeParse(settings);
  if (!read.success) return { filed: undefined, machine: true };
  return { filed: read.data.filed, machine: read.data.source !== undefined };
}

/**
 * Names a card to a person by the one rule every message that names a run's card follows: the card filed for the run, when there is one; else the card itself, its key and link, when a person wrote it; else no key and no link, since a machine finding's own link, such as a log query, may cover a whole project and names no card. A card a run carries beside its own, such as another finding of its batch, has no filed card of its own.
 * @param naming How the card's run names cards.
 * @param item The card's own key, when it has one, and link.
 * @returns The key and link to show, each when it may be shown.
 */
export function namedCard(
  naming: CardNaming,
  item: { readonly key?: string | undefined; readonly url: string | undefined },
): NamedCard {
  if (naming.filed !== undefined) return naming.filed;
  return naming.machine ? { key: undefined, url: undefined } : { key: item.key, url: item.url };
}

/**
 * Names in a run's notice its card as `namedCard` does, with a machine-written item's mount as the source, of the card and of a ready pull request's or a review done's headline, linked to the item through the card's finding: the filed card's key linked to it once it is filed, and before that no key and no link, only the item's title with its source and finding; a review done carries no finding, and a run of a card on its own tracker is left as it is.
 * @param settings The run's settings.
 * @param notice The notice.
 * @returns The notice, naming the filed card and the source when the run has them.
 */
export function filedNotice(settings: unknown, notice: Notice): Notice {
  const read = RunNamed.safeParse(settings);
  if (!read.success || !('card' in notice) || notice.card === undefined) return notice;
  const { source, filed } = read.data;
  if (source === undefined && filed === undefined) return notice;
  const item = notice.card;
  const review = notice.kind === 'review_done';
  const named = namedCard(namingOf(settings), { key: item.id, url: item.url });
  const card: NoticeCard = {
    ...item,
    id: named.key,
    url: named.url,
    ...(item.url === undefined || review ? {} : { finding: item.url }),
    source: source ?? item.source,
  };
  if (notice.kind === 'pulls_ready' || notice.kind === 'review_done')
    return { ...notice, card, source: source ?? notice.source };
  return { ...notice, card };
}
