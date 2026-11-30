import { err, fromThrowing, ok, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { badAnswer, type Call } from '../client/mapping';
import type { Session } from '../client/rest';

/** The most incidents one page asks for, UptimeRobot's own maximum. */
export const pageLimit = 200;

/** One incident of UptimeRobot's incident list, with the fields Edgar reads; the others are dropped. */
export const Incident = z.object({
  id: z.string().min(1).max(100),
  type: z.string().max(40),
  reason: z.string().max(2000),
  monitor: z.object({
    id: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
    friendlyName: z.string().max(500).nullable(),
  }),
  startedAt: z.iso.datetime({ offset: true }),
  resolvedAt: z.iso.datetime({ offset: true }).nullable(),
});

/** One incident of UptimeRobot's incident list. */
export type Incident = z.output<typeof Incident>;

/** One page of incidents: those that parsed, how many parts could not be read (each incident that did not parse, and a next page whose cursor did not), the cursor of the next page, and the bytes it took. */
export interface IncidentPage {
  readonly incidents: readonly Incident[];
  readonly unreadable: number;
  readonly next: string | undefined;
  readonly bytes: number;
}

/** The shape of UptimeRobot's opaque cursor. */
export const cursorShape = /^[A-Za-z0-9_-]{1,512}$/;

/** A page of the incident list; UptimeRobot leaves `nextLink` out on the last page, or sends it as null. */
const Listed = z.object({
  nextLink: z.string().max(4096).nullable().optional(),
  data: z.array(z.unknown()).max(pageLimit),
});

const call: Call = { operation: 'incidents.list', target: undefined };

/**
 * Reads the cursor out of a next link, so the next call goes to the declared API and never to the link itself.
 * @param link The next link, or null on the last page.
 * @returns The cursor, or undefined when there is none or it has the wrong shape.
 */
function cursorOf(link: string | null): string | undefined {
  if (link === null) return undefined;
  const url = fromThrowing(
    () => new URL(link, 'https://api.uptimerobot.com'),
    () => undefined,
  );
  const cursor = url.ok ? url.value.searchParams.get('cursor') : null;
  return cursor !== null && cursorShape.test(cursor) ? cursor : undefined;
}

/**
 * Reads one page of incidents.
 * @param reader The session.
 * @param query The filters, the limit and the cursor.
 * @param signal Cancels the call.
 * @param budget The most bytes the answer may take.
 * @returns The page, or the classified failure.
 */
export async function readPage(
  reader: Session,
  query: URLSearchParams,
  signal: AbortSignal,
  budget?: number,
): Promise<Result<IncidentPage, ProviderError>> {
  const answer = await reader.get(call, '/incidents', query, signal, budget);
  if (!answer.ok) return answer;
  const listed = Listed.safeParse(answer.value.json);
  if (!listed.success) return err(badAnswer(call, listed.error.issues));
  const parsed = listed.data.data.map((incident) => Incident.safeParse(incident));
  const incidents = parsed.flatMap((incident) => (incident.success ? [incident.data] : []));
  const link = listed.data.nextLink ?? null;
  const next = cursorOf(link);
  const cut = link !== null && next === undefined ? 1 : 0;
  return ok({
    incidents,
    unreadable: parsed.length - incidents.length + cut,
    next,
    bytes: answer.value.bytes,
  });
}
