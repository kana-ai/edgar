import { describe, expect, test } from 'bun:test';
import { err, feedPosition, ok, type Logger, type ProviderError } from '@edgar/core';
import { z } from 'zod';
import type { Answer, Session } from '../../src/client/rest';
import {
  trackedLimit,
  uptimeFeeder,
  windowMinutes,
  type UptimeFeedContext,
} from '../../src/incidents/feeder';

const signal = new AbortController().signal;
const now = Date.parse('2026-11-28T10:00:00Z');
const seconds = (iso: string) => Date.parse(iso) / 1000;

/**
 * Builds one open downtime incident as UptimeRobot's incident list documents it, with made-up ids and names.
 * @param monitor The monitor id.
 * @param startedAt When it went down.
 * @returns The incident as UptimeRobot sends it.
 */
function incident(
  monitor: number,
  startedAt = '2026-11-28T09:40:00.000Z',
): Record<string, unknown> {
  return {
    id: `3198499713814${monitor}`,
    status: 'Ongoing',
    type: 'Downtime',
    cause: 1,
    reason: 'Connection Timeout',
    monitor: { id: monitor, friendlyName: 'Checkout API' },
    commentsCount: 0,
    startedAt,
    resolvedAt: null,
    duration: null,
    includeInReports: true,
  };
}

/**
 * Wraps incidents in UptimeRobot's documented page shape.
 * @param data The incidents.
 * @param cursor The cursor of the next page, if any.
 * @returns The page body.
 */
function page(data: readonly unknown[], cursor?: string) {
  const nextLink =
    cursor === undefined
      ? null
      : `https://api.uptimerobot.com/v3/incidents?cursor=${cursor}&limit=200`;
  return { nextLink, data };
}

/**
 * Tells a queued failure from a queued body.
 * @param value The queued value.
 * @returns True for a provider error.
 */
function isFailure(value: unknown): value is ProviderError {
  return typeof value === 'object' && value !== null && 'provider' in value;
}

/**
 * Polls once with the given answers.
 * @param answers The bodies or failures, in order.
 * @param open The followed monitors of the saved position, if any.
 * @param mount The monitors the mount skips and its down delay, if any.
 * @returns The result, the queries sent and the warnings logged.
 */
async function poll(
  answers: readonly unknown[],
  open: readonly (readonly number[])[] | null = null,
  mount: Pick<UptimeFeedContext, 'skip' | 'downAfterSeconds'> = {},
) {
  const queries: string[] = [];
  const warnings: unknown[] = [];
  const queue = [...answers];
  const reader: Session = {
    get: async (_call, path, query) => {
      queries.push(`${path}?${query.toString()}`);
      const next = queue.shift();
      if (isFailure(next)) return err(next);
      const answer: Answer = { json: next, headers: new Headers(), bytes: 0 };
      return ok(answer);
    },
  };
  const log: Logger = {
    info: () => undefined,
    warn: (...values) => {
      warnings.push(values);
    },
    error: () => undefined,
  };
  const saved = open === null ? null : feedPosition.parse(JSON.stringify({ open }));
  const result = await uptimeFeeder({ session: reader, now: () => now, log, ...mount }).poll(
    saved,
    signal,
  );
  return { result, queries, warnings };
}

const Position = z.object({
  open: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])),
});

/**
 * Reads the followed monitors out of a result.
 * @param next The next position.
 * @returns The followed monitors.
 */
function followed(next: string) {
  return Position.parse(JSON.parse(next)).open;
}

const opened = seconds('2026-11-28T09:40:00.000Z');

describe('uptimeFeeder', () => {
  test('reads a last page with no nextLink at all, as UptimeRobot sends when nothing is open', async () => {
    const { result } = await poll([{ data: [] }, { data: [incident(7)] }]);
    expect(result).toMatchObject({ ok: true, value: { items: [], complete: true } });
    const down = await poll([{ data: [incident(7)] }]);
    expect(down.result.ok && down.result.value.items.map((item) => item.state)).toEqual(['open']);
  });

  test('never raises a monitor the mount skips, by id or by a part of its name, case aside', async () => {
    const named = {
      ...incident(800123458),
      monitor: { id: 800123458, friendlyName: 'API /Workers_Check' },
    };
    const { result } = await poll([page([incident(800123456), incident(800123457), named])], null, {
      skip: ['800123456', '/workers_check'],
    });
    expect(result.ok && result.value.items.map((item) => String(item.upstreamId))).toEqual([
      `800123457-${opened}`,
    ]);
    expect(result.ok && followed(result.value.next).map(([monitor]) => monitor)).toEqual([
      800123457,
    ]);
  });

  test('raises an outage only once it has lasted the down delay', async () => {
    const young = incident(800123457, '2026-11-28T09:58:00.000Z');
    const { result } = await poll([page([incident(800123456), young])], null, {
      downAfterSeconds: 180,
    });
    expect(result.ok && result.value.items.map((item) => String(item.upstreamId))).toEqual([
      `800123456-${opened}`,
    ]);
    const later = await poll([page([young])], null, { downAfterSeconds: 60 });
    expect(later.result.ok && later.result.value.items).toHaveLength(1);
  });

  test('opens one incident per monitor that is down, written by the incident author', async () => {
    const { result, queries } = await poll([page([incident(800123456), incident(800123457)])]);
    expect(queries).toEqual(['/incidents?status=open&type=Downtime&limit=200']);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items[0]).toMatchObject({
      upstreamId: `800123456-${opened}`,
      version: '2026-11-28T09:40:00.000Z',
      author: { id: 'logs:uptimerobot', email: undefined },
      title: 'Checkout API is down',
      labels: ['incident', 'downtime'],
      url: 'https://dashboard.uptimerobot.com/monitors/800123456',
      state: 'open',
    });
    expect(result.value.items[0]?.body).toContain('<<<data-');
    expect(result.value.items[0]?.body).toContain('Connection Timeout');
    expect(followed(result.value.next)).toEqual([
      [800123456, opened, 0, 1],
      [800123457, opened, 0, 1],
    ]);
    expect(result.value.complete).toBe(true);
  });

  test('sends nothing for a monitor that is still down', async () => {
    const { result } = await poll([page([incident(800123456)])], [[800123456, opened, 0, 1]]);
    expect(result.ok && result.value.items).toEqual([]);
  });

  test('resolves the incident of a monitor that is back up', async () => {
    const { result } = await poll([page([])], [[800123456, opened, 0, 1]]);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items).toMatchObject([
      {
        upstreamId: `800123456-${opened}`,
        state: 'closed',
        version: new Date(now).toISOString(),
        title: 'A monitor on UptimeRobot is back up',
      },
    ]);
    expect(followed(result.value.next)).toEqual([[800123456, opened, now / 1000, 1]]);
  });

  test('reopens the same incident when a monitor flaps within the window', async () => {
    const resolved = seconds('2026-11-28T09:45:00.000Z');
    const again = incident(800123456, '2026-11-28T09:50:00.000Z');
    const { result } = await poll([page([again])], [[800123456, opened, resolved, 1]]);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items).toMatchObject([
      { upstreamId: `800123456-${opened}`, state: 'open', version: '2026-11-28T09:50:00.000Z' },
    ]);
    expect(result.value.items[0]?.body).toContain('It went down 2 times');
    expect(followed(result.value.next)).toEqual([[800123456, opened, 0, 2]]);
  });

  test('opens a new incident when a monitor goes down again after the window', async () => {
    const resolved = seconds('2026-11-28T08:00:00.000Z');
    const { result } = await poll(
      [page([incident(800123456)])],
      [[800123456, resolved - 600, resolved, 3]],
    );
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items).toMatchObject([
      { upstreamId: `800123456-${opened}`, state: 'open' },
    ]);
    expect(followed(result.value.next)).toEqual([[800123456, opened, 0, 1]]);
  });

  test('forgets a monitor back up for longer than the window', async () => {
    const resolved = now / 1000 - windowMinutes * 60;
    const { result } = await poll([page([])], [[800123456, opened, resolved, 1]]);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items).toEqual([]);
    expect(followed(result.value.next)).toEqual([]);
  });

  test('follows the next page cursor, never the link itself', async () => {
    const { queries } = await poll([
      page([incident(1)], 'MTc4OTA0NTYwMDAwMHwxNDAw'),
      page([incident(2)]),
    ]);
    expect(queries).toEqual([
      '/incidents?status=open&type=Downtime&limit=200',
      '/incidents?status=open&type=Downtime&limit=200&cursor=MTc4OTA0NTYwMDAwMHwxNDAw',
    ]);
  });

  test('resolves nothing when an incident does not parse', async () => {
    const { result } = await poll([page([{ id: 'broken' }])], [[800123456, opened, 0, 1]]);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items).toEqual([]);
    expect(followed(result.value.next)).toEqual([[800123456, opened, 0, 1]]);
  });

  test('raises no more monitors than the position can follow, and warns', async () => {
    const full = Array.from({ length: trackedLimit }, (_unused, index) => [
      index + 1,
      opened,
      0,
      1,
    ]);
    const down = full.map(([monitor]) => incident(monitor ?? 0));
    const { result, warnings } = await poll([page([...down, incident(9999)])], full);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(feedPosition.safeParse(result.value.next).success).toBe(true);
  });

  test('passes a session failure through', async () => {
    const limited: ProviderError = {
      code: 'error_uptimerobot_rate_limited',
      kind: 'rate_limited',
      message: 'limited',
      fix: 'wait',
      retry: 'temporary',
      progress: 'refused',
      provider: 'uptimerobot',
      operation: 'incidents.list',
      vendorCode: '000-014',
      target: undefined,
      cause: undefined,
    };
    const { result } = await poll([limited]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_uptimerobot_rate_limited', retry: 'temporary' },
    });
  });

  test('resolves nothing when the next page cursor cannot be read', async () => {
    const cut = {
      nextLink: 'https://api.uptimerobot.com/v3/incidents?cursor=not%20a%20cursor',
      data: [],
    };
    const { result, queries } = await poll([cut], [[800123456, opened, 0, 1]]);
    if (!result.ok) throw new Error(result.error.code);
    expect(queries).toHaveLength(1);
    expect(result.value.items).toEqual([]);
    expect(followed(result.value.next)).toEqual([[800123456, opened, 0, 1]]);
  });

  test('maps a page of the wrong shape to a bad answer', async () => {
    const { result } = await poll([{ items: [] }]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_uptimerobot_bad_answer' } });
  });

  test('starts over from a position it did not write as from no position', async () => {
    const seen = ({ result, queries }: Awaited<ReturnType<typeof poll>>) =>
      JSON.stringify([result, queries.map((query) => query.split('?')[0])]).replaceAll(
        /data-[0-9a-f]{32}/g,
        'fence',
      );
    const fresh = await poll([page([incident(800123456)])]);
    const unread = await poll([page([incident(800123456)])], [[0, 1, 2]]);
    expect(fresh.result.ok).toBe(true);
    expect(seen(unread)).toBe(seen(fresh));
  });
});
