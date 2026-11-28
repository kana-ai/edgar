import {
  err,
  feedPosition,
  fence,
  fromThrowing,
  incidentAuthor,
  ok,
  problem,
  untrusted,
  upstreamId,
  type FeedItem,
  type FeedPosition,
  type Feeder,
  type Logger,
  type PollPage,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { notSent, type Call } from '../client/mapping';
import type { Session } from '../client/rest';
import { errors } from '../error';
import { pageLimit, readPage, type Incident } from './page';

/** What the UptimeRobot feeder is built from: its session, the clock, a logger and, when the mount sets them, the monitors it never raises and how long a monitor must stay down before it is raised. */
export interface UptimeFeedContext {
  readonly session: Session;
  readonly now: () => number;
  readonly log: Logger;
  readonly skip?: readonly string[];
  readonly downAfterSeconds?: number;
}

/** Which outages one poll raises: the monitors it never raises and when an outage counts, in unix seconds. */
interface Raising {
  readonly skip: readonly string[];
  readonly latest: number;
}

/** How long a monitor that came back up keeps its incident open to a new outage, so a flapping monitor stays one work item. */
export const windowMinutes = 60;

/** The most monitors the position follows at once, so it stays within 2048 characters. */
export const trackedLimit = 40;

/** The most pages of open incidents one poll reads. */
const pagesPerPoll = 5;

const windowSeconds = windowMinutes * 60;

const Tracked = z.tuple([
  z.int().min(1).max(Number.MAX_SAFE_INTEGER),
  z.int().min(0),
  z.int().min(0),
  z.int().min(1),
]);

const Position = z.strictObject({ open: z.array(Tracked).max(trackedLimit) });

/** One followed monitor: when its incident opened, when it came back up (0 while down), and how many outages it holds, in unix seconds. */
interface Followed {
  opened: number;
  resolved: number;
  count: number;
}

/** The open downtime incidents one poll read, and whether that is all of them. */
interface Down {
  readonly incidents: readonly Incident[];
  readonly whole: boolean;
}

const call: Call = { operation: 'incidents.list', target: undefined };

/**
 * Parses a saved position: the monitors followed, as [monitor, opened, resolved, count].
 * @param position The saved position; null follows none.
 * @returns The followed monitors by id, or `error_uptimerobot_position_invalid`, never sent.
 */
function readPosition(position: FeedPosition | null): Result<Map<number, Followed>, ProviderError> {
  if (position === null) return ok(new Map());
  const json = fromThrowing(
    (): unknown => JSON.parse(position),
    () => undefined,
  );
  const parsed = Position.safeParse(json.ok ? json.value : undefined);
  if (!parsed.success)
    return err(
      notSent(problem(errors, 'error_uptimerobot_position_invalid'), call, parsed.error.issues),
    );
  const entries = parsed.data.open.map(
    ([monitor, opened, resolved, count]) => [monitor, { opened, resolved, count }] as const,
  );
  return ok(new Map(entries));
}

/**
 * Reads every open downtime incident, page by page, up to the page bound; an incident that does not parse or a bound reached makes the read partial.
 * @param context The session.
 * @param signal Cancels the calls.
 * @returns The open incidents, or the classified failure.
 */
async function readDown(
  context: UptimeFeedContext,
  signal: AbortSignal,
): Promise<Result<Down, ProviderError>> {
  const incidents: Incident[] = [];
  let [whole, cursor] = [true, ''];
  for (let page = 0; page < pagesPerPoll; page += 1) {
    const query = new URLSearchParams({
      status: 'open',
      type: 'Downtime',
      limit: String(pageLimit),
    });
    if (cursor !== '') query.set('cursor', cursor);
    const read = await readPage(context.session, query, signal);
    if (!read.ok) return read;
    incidents.push(...read.value.incidents);
    if (read.value.unreadable > 0) whole = false;
    if (read.value.next === undefined) return ok({ incidents, whole });
    cursor = read.value.next;
  }
  return ok({ incidents, whole: false });
}

/**
 * Builds the work item of a monitor that is down: the monitor and the time its incident opened name it, and the reason UptimeRobot gives is fenced as data.
 * @param monitor The monitor id.
 * @param followed Its incident.
 * @param incident The open UptimeRobot incident.
 * @param version When this outage began, in ISO form.
 * @returns The open feed item.
 */
function downItem(
  monitor: number,
  followed: Followed,
  incident: Incident,
  version: string,
): FeedItem {
  const name = incident.monitor.friendlyName ?? `monitor ${monitor}`;
  const opened = new Date(followed.opened * 1000).toISOString();
  const body = [
    `UptimeRobot monitor ${monitor} is down since ${incident.startedAt}.`,
    ...(followed.count > 1
      ? [
          `It went down ${followed.count} times since ${opened}; one work item covers them while it comes back within ${windowMinutes} minutes.`,
        ]
      : []),
    'What UptimeRobot reports:',
    fence(untrusted(`${name}\n${incident.reason}`), 'uptimerobot incident', { maxBytes: 2048 }),
  ];
  return {
    upstreamId: upstreamId.parse(`${monitor}-${followed.opened}`),
    version,
    author: { id: `${incidentAuthor}uptimerobot`, email: undefined },
    title: untrusted(`${name} is down`),
    body: untrusted(body.join('\n')),
    labels: ['incident', 'downtime'],
    url: `https://dashboard.uptimerobot.com/monitors/${monitor}`,
    state: 'open',
  };
}

/**
 * Builds the work item of a monitor that came back up, which resolves its incident.
 * @param monitor The monitor id.
 * @param followed Its incident, resolved.
 * @returns The closed feed item.
 */
function upItem(monitor: number, followed: Followed): FeedItem {
  const at = new Date(followed.resolved * 1000).toISOString();
  const opened = new Date(followed.opened * 1000).toISOString();
  return {
    upstreamId: upstreamId.parse(`${monitor}-${followed.opened}`),
    version: at,
    author: { id: `${incidentAuthor}uptimerobot`, email: undefined },
    title: untrusted(`Monitor ${monitor} is back up`),
    body: untrusted(
      `UptimeRobot monitor ${monitor} is back up at ${at}, after ${followed.count} outages since ${opened}.`,
    ),
    labels: ['incident', 'downtime'],
    url: `https://dashboard.uptimerobot.com/monitors/${monitor}`,
    state: 'closed',
  };
}

/**
 * Tells whether a monitor is one the mount never raises: its id, or a text its name holds, case aside.
 * @param incident The incident.
 * @param skip The ids and name parts to skip.
 * @returns True when it is skipped.
 */
function skipped(incident: Incident, skip: readonly string[]): boolean {
  const name = (incident.monitor.friendlyName ?? '').toLowerCase();
  return skip.some(
    (entry) => entry === String(incident.monitor.id) || name.includes(entry.toLowerCase()),
  );
}

/**
 * Opens or reopens the incident of each monitor that is down: a skipped monitor and an outage younger than the delay are left for now, a monitor already down stays as it is, one back up within the window reopens its incident, any other starts a new incident while the position has room.
 * @param followed The followed monitors, changed in place.
 * @param incidents The open downtime incidents.
 * @param raising The monitors to skip and the latest start that counts.
 * @returns The items to send, and how many monitors found no room.
 */
function raise(followed: Map<number, Followed>, incidents: readonly Incident[], raising: Raising) {
  const items: FeedItem[] = [];
  let dropped = 0;
  for (const incident of incidents) {
    const monitor = incident.monitor.id;
    const started = Math.floor(Date.parse(incident.startedAt) / 1000);
    const known = followed.get(monitor);
    if (known?.resolved === 0 || started > raising.latest || skipped(incident, raising.skip))
      continue;
    if (known !== undefined && started - known.resolved < windowSeconds) {
      const version = new Date(Math.max(started, known.resolved + 1) * 1000).toISOString();
      [known.resolved, known.count] = [0, known.count + 1];
      items.push(downItem(monitor, known, incident, version));
      continue;
    }
    if (known === undefined && followed.size >= trackedLimit) {
      dropped += 1;
      continue;
    }
    const fresh = { opened: started, resolved: 0, count: 1 };
    followed.set(monitor, fresh);
    items.push(downItem(monitor, fresh, incident, new Date(started * 1000).toISOString()));
  }
  return { items, dropped };
}

/**
 * Resolves the incident of each followed monitor that has no open downtime incident any more, and forgets monitors back up for longer than the window.
 * @param followed The followed monitors, changed in place.
 * @param down The monitors that are down.
 * @param now The time of the poll, in unix seconds.
 * @returns The items to send.
 */
function resolve(
  followed: Map<number, Followed>,
  down: ReadonlySet<number>,
  now: number,
): readonly FeedItem[] {
  const items: FeedItem[] = [];
  for (const [monitor, known] of followed) {
    if (known.resolved === 0 && !down.has(monitor)) {
      known.resolved = now;
      items.push(upItem(monitor, known));
    }
    if (known.resolved !== 0 && now - known.resolved >= windowSeconds) followed.delete(monitor);
  }
  return items;
}

/**
 * Reads the open downtime incidents and keeps one work item per monitor: opened once it has been down for the delay, resolved when it comes back up, reopened when it flaps within the window; a skipped monitor is never raised, and a partial read resolves nothing.
 * @param context The session, the clock and the logger.
 * @param position Where the last poll ended.
 * @param signal Cancels the calls.
 * @returns The page, always complete, or the classified failure.
 */
async function pollMonitors(
  context: UptimeFeedContext,
  position: FeedPosition | null,
  signal: AbortSignal,
): Promise<Result<PollPage, ProviderError>> {
  const at = readPosition(position);
  if (!at.ok) return at;
  const read = await readDown(context, signal);
  if (!read.ok) return read;
  const followed = at.value;
  const now = Math.floor(context.now() / 1000);
  const raising = { skip: context.skip ?? [], latest: now - (context.downAfterSeconds ?? 0) };
  const raised = raise(followed, read.value.incidents, raising);
  const down = new Set(read.value.incidents.map((incident) => incident.monitor.id));
  const resolved = read.value.whole ? resolve(followed, down, now) : [];
  if (raised.dropped > 0)
    context.log.warn('uptimerobot monitors over the followed limit were not raised', {
      dropped: raised.dropped,
      limit: trackedLimit,
    });
  const open = [...followed].map(([monitor, known]) => [
    monitor,
    known.opened,
    known.resolved,
    known.count,
  ]);
  return ok({
    items: [...raised.items, ...resolved],
    next: feedPosition.parse(JSON.stringify({ open })),
    complete: true,
  });
}

/**
 * Builds the UptimeRobot feeder: monitors that are down become incidents written by the incident author, one open incident per monitor, resolved when it comes back up.
 * @param context The session, the clock and the logger.
 * @returns The feeder.
 */
export function uptimeFeeder(context: UptimeFeedContext): Feeder {
  return { poll: (position, signal) => pollMonitors(context, position, signal) };
}
