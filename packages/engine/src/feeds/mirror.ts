import { cardIdOf, type UpstreamId } from '@edgar/core';
import { z } from 'zod';
import { lineageMarker, machineWritten } from './trust';

/** A run's settings as far as its tracker card goes: the tracker mount, and the card Edgar filed there for a machine-written item, if it did. */
const RunCard = z.object({ tracker: z.string().min(1), card: z.string().min(1).optional() });

/** The tracker a feed names when it writes back nowhere. */
const noTracker = 'none';

/** The longest title a filed card takes. */
const titleLength = 200;

/** The card a run of a machine-written item files on its feed's tracker: the tracker mount, the id the card is filed under, and the card as the owed `file` write stores it. */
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

/**
 * Plans the card a run files on its feed's tracker when a machine wrote its item, such as a scanner finding or a log incident, and the tracker is another mount, as earlier versions filed each finding; the card carries the item's title and link, never its body, and its hidden marker keeps it from waking a run of its own.
 * @param feed The feed's mount and tracker.
 * @param item The item.
 * @param key The card's key: the run's project and trigger key, the same for a retry.
 * @returns The card, or undefined when the run writes back to its own item or nowhere.
 */
export function mirrorOf(
  feed: { readonly mount: string; readonly tracker: string },
  item: Parameters<typeof machineWritten>[0] & { readonly title: string; readonly url: string },
  key: string,
): Mirror | undefined {
  if (!machineWritten(item) || feed.tracker === noTracker || feed.tracker === feed.mount)
    return undefined;
  const title = item.title.trim().slice(0, titleLength) || `A finding from ${feed.mount}`;
  const body = `EDGAR is working on this finding from ${feed.mount}: ${item.url}\n\n${lineageMarker}card -->`;
  return {
    tracker: feed.tracker,
    id: cardIdOf(key),
    desired: JSON.stringify({ key, title, body }),
  };
}
