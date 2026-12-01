import type { Client, OutputOf, Refusal } from '@edgar/contracts';
import type { ErrorDetail, ErrorRow, ErrorsData, Remote } from '@edgar/ui/screens';
import type { ErrorsAddress } from '#web/library/rules/address';
import { clockOf, startedOf } from '#web/library/rules/format';
import { refusalStateOf } from '#web/library/rules/outcome';
import { triageOf, upstream } from './feeder';

/** The Errors page, or `unavailable` when the server did not answer, or the refusal that denies it. */
export type ErrorsLoad =
  | { readonly kind: 'refused'; readonly refusal: Refusal }
  | { readonly kind: 'loaded'; readonly errors: Remote<ErrorsData, 'unavailable'> };

type Kind = OutputOf<'errors'>['errors'][number];

/**
 * Says when something happened in a cell: the clock alone today, else the day.
 * @param instant An ISO time, or null when the sighting kept none.
 * @param now The moment the page is drawn.
 * @param zone The reader's IANA zone.
 * @returns "09:44", "Yesterday", "Nov 3", or "Not known".
 */
function dayOf(instant: string | null, now: Date, zone: string): string {
  return instant === null ? 'Not known' : startedOf(instant, now, zone);
}

/**
 * Says when something happened in the panel: the clock alone today, else the day and the clock.
 * @param instant An ISO time, or null when the sighting kept none.
 * @param now The moment the page is drawn.
 * @param zone The reader's IANA zone.
 * @returns "10:21", "Nov 28, 08:02", or "Not known".
 */
function momentOf(instant: string | null, now: Date, zone: string): string {
  if (instant === null) return 'Not known';
  const day = startedOf(instant, now, zone);
  const clock = clockOf(instant, zone);
  return day === clock ? clock : `${day}, ${clock}`;
}

/**
 * Says how often a kind of error was seen, and in how many incidents when more than one.
 * @param kind The kind of error.
 * @returns "Once", "48 times" or "1,204 times in 3 incidents".
 */
export function seenOf(kind: Pick<Kind, 'seen' | 'incidents'>): string {
  const times = kind.seen <= 1 ? 'Once' : `${kind.seen.toLocaleString('en-US')} times`;
  return kind.incidents > 1 ? `${times} in ${kind.incidents} incidents` : times;
}

/**
 * Builds the row of one kind of error.
 * @param kind The kind of error.
 * @param now The moment the page is drawn.
 * @param zone The reader's IANA zone.
 * @returns The row.
 */
function rowOf(kind: Kind, now: Date, zone: string): ErrorRow {
  return {
    id: kind.id,
    title: kind.title,
    sub: `${kind.project} · ${kind.source}`,
    seen: kind.seen,
    firstSeen: dayOf(kind.firstSeenAt, now, zone),
    lastSeen: dayOf(kind.lastSeenAt, now, zone),
    triage: triageOf(kind),
  };
}

/**
 * Builds the panel behind one kind of error: how often and when it was seen, its newest incident's state upstream or its run, and what its newest sighting said.
 * @param kind The kind of error.
 * @param now The moment the page is drawn.
 * @param zone The reader's IANA zone.
 * @returns The panel's data.
 */
function detailOf(kind: Kind, now: Date, zone: string): ErrorDetail {
  return {
    sub: `${kind.project} · ${kind.source} · last seen ${dayOf(kind.lastSeenAt, now, zone)}`,
    properties: [
      { label: 'Seen', value: seenOf(kind) },
      { label: 'First seen', value: momentOf(kind.firstSeenAt, now, zone) },
      { label: 'Last seen', value: momentOf(kind.lastSeenAt, now, zone) },
      ...(kind.run === null
        ? kind.state === null
          ? []
          : [{ label: 'Upstream', value: upstream[kind.state] }]
        : [{ label: 'Run', value: `${kind.run.runId.slice(0, 8)} · ${triageOf(kind).label}` }]),
    ],
    text: kind.body,
    ...(kind.run === null ? {} : { runId: kind.run.runId }),
  };
}

/**
 * Maps a page of kinds of error onto the Errors screen.
 * @param found The errors route's answer.
 * @param address The filters and the page asked for.
 * @param now The moment the page is drawn.
 * @param zone The reader's IANA zone.
 * @returns What the Errors screen shows.
 */
export function errorsOf(
  found: OutputOf<'errors'>,
  address: ErrorsAddress,
  now: Date,
  zone: string,
): ErrorsData {
  return {
    rows: found.errors.map((kind) => rowOf(kind, now, zone)),
    details: Object.fromEntries(found.errors.map((kind) => [kind.id, detailOf(kind, now, zone)])),
    page: { index: address.page, size: address.size, total: found.count },
    filters: {
      ...(address.source === undefined ? {} : { source: address.source }),
      ...(address.project === undefined ? {} : { project: address.project }),
    },
    sources: found.sources,
    projects: found.projects,
  };
}

/**
 * Reads one page of the kinds of error log feeders brought in.
 * @param client The client for this request.
 * @param address The filters and the page.
 * @param now The moment the page is drawn.
 * @param zone The reader's IANA zone.
 * @returns The page, the screen's Retry when the server did not answer, or the refusal.
 */
export async function loadErrors(
  client: Client,
  address: ErrorsAddress,
  now: Date,
  zone: string,
): Promise<ErrorsLoad> {
  const found = await client.call('errors', {
    ...(address.source === undefined ? {} : { source: address.source }),
    ...(address.project === undefined ? {} : { project: address.project }),
    limit: address.size,
    offset: (address.page - 1) * address.size,
  });
  if (found.ok)
    return {
      kind: 'loaded',
      errors: {
        state: 'loaded',
        result: { ok: true, value: errorsOf(found.value, address, now, zone) },
      },
    };
  return refusalStateOf(found.error) === 'failed'
    ? { kind: 'loaded', errors: { state: 'loaded', result: { ok: false, error: 'unavailable' } } }
    : { kind: 'refused', refusal: found.error };
}
