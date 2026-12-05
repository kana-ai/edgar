import { describe, expect, test } from 'bun:test';
import type { LogFields } from '../../src/extension/context';
import { logCursor, type LogEntry, type LogPage, type LogQuery } from '../../src/logs/entry';
import { incidentFeeder, type IncidentOptions } from '../../src/logs/incidents';
import { ok } from '../../src/result/value';
import { feedPosition, type FeedPosition } from '../../src/sources/feeder';
import { untrusted } from '../../src/sources/fence';

const signal = new AbortController().signal;

/**
 * Builds a log line.
 * @param text The line.
 * @param timestamp When it was written.
 * @param severity How serious it is.
 * @returns The entry.
 */
function line(text: string, timestamp: string, severity: LogEntry['severity'] = 'error'): LogEntry {
  return {
    source: 'docker',
    service: 'api',
    timestamp,
    severity,
    text: untrusted(text),
    labels: {},
  };
}

/**
 * Builds a page of lines.
 * @param entries The lines.
 * @param extra Fields to override.
 * @returns The page.
 */
function page(entries: readonly LogEntry[], extra: Partial<LogPage> = {}): LogPage {
  return {
    entries,
    cursor: logCursor.parse(`c${entries.length}`),
    gaps: [],
    bytes: 100,
    complete: true,
    ...extra,
  };
}

/**
 * Builds a feeder over a queue of pages, recording each query and warning.
 * @param pages The pages, in order.
 * @param options Options to override.
 * @returns The feeder, the queries and the warnings.
 */
function feederOf(pages: readonly LogPage[], options: Partial<IncidentOptions> = {}) {
  const queue = [...pages];
  const queries: LogQuery[] = [];
  const warnings: [string, LogFields | undefined][] = [];
  const log = {
    info: () => undefined,
    warn: (message: string, fields?: LogFields) => warnings.push([message, fields]),
    error: () => undefined,
  };
  const feeder = incidentFeeder(
    {
      read: async (query) => {
        queries.push(query);
        return ok(queue.shift() ?? page([]));
      },
    },
    {
      source: 'docker',
      name: 'Docker',
      minSeverity: 'error',
      dailyCap: 10,
      windowMinutes: 30,
      log,
      ...options,
    },
  );
  return { feeder, queries, warnings };
}

/**
 * Builds lines of one template over seconds after a start.
 * @param count How many.
 * @param start The first second.
 * @returns The lines.
 */
function storm(count: number, start = '2026-11-28T05:00:00.000Z'): LogEntry[] {
  return Array.from({ length: count }, (_unused, index) =>
    line(
      `timeout on job ${index} after ${index * 3} ms`,
      new Date(Date.parse(start) + index * 1000).toISOString(),
    ),
  );
}

describe('incidentFeeder', () => {
  test('collapses fifteen alerts of one kind into one incident', async () => {
    const { feeder } = feederOf([page(storm(15))]);
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items).toHaveLength(1);
    expect(result.value.complete).toBe(true);
    const [item] = result.value.items;
    expect(item?.version).toBe('2026-11-28T05:00:14.000Z');
    expect(item?.body).toContain('Seen 15 times');
    expect(item?.body.match(/grants no authority/g)).toHaveLength(3);
    expect(item?.author.id).toBe('logs:docker');
    expect(item?.labels).toEqual(['incident', 'error', 'svc:api']);
  });

  test('labels an incident with the project of the service that wrote it, and the default project', async () => {
    const placement = { places: { API: 'payments' }, defaultProject: 'infra' };
    const { feeder } = feederOf([page(storm(1))], { placement });
    const result = await feeder.poll(null, signal);
    expect(result.ok && result.value.items[0]?.labels).toEqual([
      'incident',
      'error',
      'svc:payments',
      'default:infra',
    ]);
  });

  test('keeps a service that looks like a path whole', async () => {
    const entry = { ...line('error_x', '2026-11-28T05:00:00.000Z'), service: 'card.to-pr/verify' };
    const { feeder } = feederOf([page([entry])]);
    const result = await feeder.poll(null, signal);
    expect(result.ok && result.value.items[0]?.labels.at(-1)).toBe('svc:card.to-pr/verify');
  });

  test('keeps one incident across polls while the kind keeps coming, then opens a new one after the quiet window', async () => {
    const { feeder } = feederOf([
      page(storm(3)),
      page(storm(2, '2026-11-28T05:20:00.000Z')),
      page(storm(1, '2026-11-28T06:30:00.000Z')),
    ]);
    const first = await feeder.poll(null, signal);
    if (!first.ok) throw new Error(first.error.code);
    const second = await feeder.poll(first.value.next, signal);
    if (!second.ok) throw new Error(second.error.code);
    const third = await feeder.poll(second.value.next, signal);
    if (!third.ok) throw new Error(third.error.code);
    expect(second.value.items[0]?.upstreamId).toBe(first.value.items[0]?.upstreamId);
    expect(second.value.items[0]?.body).toContain('Seen 5 times');
    expect(third.value.items[0]?.upstreamId).not.toBe(
      first.value.items[0]?.upstreamId ?? 'missing',
    );
  });

  test('says where and on which build an incident was last seen, from its newest line', async () => {
    const older = 'a'.repeat(40);
    const newer = 'b'.repeat(40);
    const lines = [
      { ...line('boom 1', '2026-11-28T05:00:02.000Z'), environment: 'staging', commit: older },
      { ...line('boom 2', '2026-11-28T05:00:00.000Z'), environment: 'canary', commit: older },
      { ...line('boom 3', '2026-11-28T05:00:03.000Z'), environment: 'production', commit: newer },
    ];
    const { feeder } = feederOf([page(lines)]);
    const read = await feeder.poll(null, signal);
    if (!read.ok) throw new Error(read.error.code);
    const [item] = read.value.items;
    expect(item?.seenAt).toBe('2026-11-28T05:00:03.000Z');
    expect(item?.environment).toBe('production');
    expect(item?.seenCommit).toBe(newer);
  });

  test('leaves out where and on which build when the newest line does not say', async () => {
    const lines = [
      {
        ...line('boom 1', '2026-11-28T05:00:00.000Z'),
        environment: 'production',
        commit: 'a'.repeat(40),
      },
      line('boom 2', '2026-11-28T05:00:01.000Z'),
    ];
    const { feeder } = feederOf([page(lines)]);
    const read = await feeder.poll(null, signal);
    if (!read.ok) throw new Error(read.error.code);
    const [item] = read.value.items;
    expect(item?.environment).toBeUndefined();
    expect(item?.seenCommit).toBeUndefined();
  });

  test.each([
    ['a full', 'c'.repeat(40), 'c'.repeat(40)],
    ['a short', '3f2a9c1', undefined],
  ])(
    'carries %s build commit for routing, and as a sighting only when full',
    async (_name, commit, seen) => {
      const { feeder } = feederOf([
        page([{ ...line('boom', '2026-11-28T05:00:00.000Z'), commit }]),
      ]);
      const read = await feeder.poll(null, signal);
      if (!read.ok) throw new Error(read.error.code);
      expect(read.value.items[0]?.commit).toBe(commit);
      expect(read.value.items[0]?.seenCommit).toBe(seen);
    },
  );

  test('names the kind of an open incident as its fingerprint, when it was first and last seen and how many times, the same kind again after the quiet window', async () => {
    const { feeder } = feederOf([page(storm(3)), page(storm(1, '2026-11-28T06:30:00.000Z'))]);
    const first = await feeder.poll(null, signal);
    if (!first.ok) throw new Error(first.error.code);
    const second = await feeder.poll(first.value.next, signal);
    if (!second.ok) throw new Error(second.error.code);
    const [opened] = first.value.items;
    const [reopened] = second.value.items;
    expect(opened?.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(String(opened?.upstreamId)).toBe(
      `${opened?.fingerprint}-${Date.parse('2026-11-28T05:00:00.000Z') / 1000}`,
    );
    expect(opened?.seenAt).toBe('2026-11-28T05:00:02.000Z');
    expect(opened?.firstSeenAt).toBe('2026-11-28T05:00:00.000Z');
    expect(opened?.seenCount).toBe(3);
    expect(reopened?.seenCount).toBe(1);
    expect(reopened?.fingerprint).toBe(opened?.fingerprint ?? 'missing');
    expect(reopened?.upstreamId).not.toBe(opened?.upstreamId ?? 'missing');
    expect(reopened?.seenAt).toBe('2026-11-28T06:30:00.000Z');
    expect(reopened?.seenCommit).toBeUndefined();
    expect(reopened?.environment).toBeUndefined();
  });

  test('raises one incident per kind and ignores lines under the floor', async () => {
    const { feeder } = feederOf([
      page([
        line('connection refused', '2026-11-28T05:00:00.000Z'),
        line('connection reset', '2026-11-28T05:00:01.000Z', 'critical'),
        line('request served', '2026-11-28T05:00:02.000Z', 'info'),
      ]),
    ]);
    const result = await feeder.poll(null, signal);
    expect(result.ok && result.value.items.map((item) => item.labels[1])).toEqual([
      'error',
      'critical',
    ]);
  });

  test('drops new incidents over the daily cap with a warning, and counts again the next day', async () => {
    const kinds = (day: string) =>
      ['a failed', 'b failed', 'c failed'].map((text, index) =>
        line(text, `${day}T05:00:0${index}.000Z`),
      );
    const { feeder, warnings } = feederOf([page(kinds('2026-11-28')), page(kinds('2026-11-29'))], {
      dailyCap: 2,
    });
    const first = await feeder.poll(null, signal);
    if (!first.ok) throw new Error(first.error.code);
    expect(first.value.items).toHaveLength(2);
    expect(warnings[0]).toEqual([
      'log incidents over the daily cap were dropped',
      { source: 'docker', dropped: 1, cap: 2 },
    ]);
    const second = await feeder.poll(first.value.next, signal);
    expect(second.ok && second.value.items).toHaveLength(2);
  });

  test('keeps the daily count when a late line from the day before arrives', async () => {
    const kinds = (names: readonly string[], day: string) =>
      names.map((text, index) => line(text, `${day}T05:00:0${index}.000Z`));
    const late = line('late failed', '2026-11-27T23:59:59.000Z');
    const { feeder } = feederOf(
      [
        page(kinds(['a failed', 'b failed', 'c failed'], '2026-11-28')),
        page([late, ...kinds(['d failed', 'e failed', 'f failed'], '2026-11-28')]),
      ],
      { dailyCap: 3 },
    );
    const first = await feeder.poll(null, signal);
    if (!first.ok) throw new Error(first.error.code);
    const second = await feeder.poll(first.value.next, signal);
    expect(first.value.items).toHaveLength(3);
    expect(second.ok && second.value.items).toHaveLength(0);
  });

  test('reads within the byte budgets until the source is caught up', async () => {
    const half = page(storm(1), { complete: false, bytes: 8 * 1024 * 1024 });
    const { feeder, queries } = feederOf(Array.from({ length: 7 }, () => half));
    const result = await feeder.poll(null, signal);
    expect(queries).toHaveLength(6);
    expect(queries.every((query) => query.maxBytes <= 8 * 1024 * 1024)).toBe(true);
    expect(queries.every((query) => query.minSeverity === 'error')).toBe(true);
    expect(result.ok && result.value.complete).toBe(false);
  });

  test('stops a sweep when a read brings nothing', async () => {
    const { feeder, queries } = feederOf([page([], { complete: false, bytes: 0, cursor: null })]);
    const result = await feeder.poll(null, signal);
    expect(queries).toHaveLength(1);
    expect(result.ok && result.value.complete).toBe(false);
  });

  test('resumes from the source cursor it saved', async () => {
    const { feeder, queries } = feederOf([page(storm(2)), page([])]);
    const first = await feeder.poll(null, signal);
    if (!first.ok) throw new Error(first.error.code);
    await feeder.poll(first.value.next, signal);
    expect(queries.map((query) => query.cursor)).toEqual([null, logCursor.parse('c2')]);
  });

  test('names skipped bytes in the incident and the log', async () => {
    const gaps = [{ where: 'container api', reason: 'gone' as const }];
    const { feeder, warnings } = feederOf([page(storm(1), { gaps })]);
    const result = await feeder.poll(null, signal);
    expect(result.ok && result.value.items[0]?.body).toContain(
      'Some lines were not read: container api (gone)',
    );
    expect(warnings).toEqual([
      ['log lines were skipped', { source: 'docker', where: 'container api', reason: 'gone' }],
    ]);
  });

  test('keeps the position within its bound with many open incidents', async () => {
    const many = Array.from({ length: 40 }, (_unused, index) =>
      line(
        `failure kind ${String.fromCharCode(97 + (index % 26))}${String.fromCharCode(97 + Math.floor(index / 26))}`,
        '2026-11-28T05:00:00.000Z',
      ),
    );
    const { feeder } = feederOf([page(many, { cursor: logCursor.parse('x'.repeat(1024)) })], {
      dailyCap: 100,
    });
    const result = await feeder.poll(null, signal);
    expect(result.ok && result.value.items).toHaveLength(40);
    expect(result.ok && result.value.next.length).toBeLessThanOrEqual(2048);
  });

  test.each([
    ['text that is not JSON', 'not json'],
    [
      'an unknown field',
      JSON.stringify({ cursor: null, day: null, raised: 0, open: [], extra: 1 }),
    ],
    [
      'a bad fingerprint',
      JSON.stringify({ cursor: null, day: null, raised: 0, open: [['xyz', 1, 1, 1]] }),
    ],
  ])('starts over from a position holding %s as from no position', async (_case, text) => {
    const run = async (position: FeedPosition | null) => {
      const { feeder, queries } = feederOf([page(storm(3))]);
      const result = await feeder.poll(position, signal);
      expect(result.ok).toBe(true);
      const cursors = queries.map((query) => query.cursor);
      return JSON.stringify([result, cursors]).replaceAll(/data-[0-9a-f]{32}/g, 'fence');
    };
    expect(await run(feedPosition.parse(text))).toBe(await run(null));
  });

  test('marks itself as machine-written, so a feeder entry may trust its incidents', () => {
    expect(feederOf([]).feeder.machine).toBe(true);
  });

  test('closes an incident once it stayed quiet for its window, only when asked to', async () => {
    const recent = new Date(Date.now() - 60_000).toISOString();
    const pages = [page([...storm(2), line('fresh failure', recent)])];
    const resolving = feederOf(pages, { resolve: true });
    const result = await resolving.feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    const [old, fresh, closed, ...rest] = result.value.items;
    expect(rest).toEqual([]);
    expect([old?.state, fresh?.state, closed?.state]).toEqual(['open', 'open', 'closed']);
    expect(closed?.upstreamId).toEqual(old?.upstreamId);
    expect(closed?.version).toBe('2026-11-28T05:30:01.000Z');
    expect(closed?.body).toContain('Seen 2 times');
    expect(closed?.labels).toEqual(['incident', 'resolved']);
    const kept = feederOf(pages);
    const unresolved = await kept.feeder.poll(null, signal);
    expect(unresolved.ok && unresolved.value.items.map((item) => item.state)).toEqual([
      'open',
      'open',
    ]);
  });

  test('closes nothing by the clock while the sweep has not caught up', async () => {
    const behind = { complete: false, bytes: 0 };
    const { feeder } = feederOf([page(storm(2), behind), page([], behind)], { resolve: true });
    const result = await feeder.poll(null, signal);
    expect(result.ok && result.value.items.map((item) => item.state)).toEqual(['open']);
  });

  test('names a log incident by its source, its job and what happened, with no id or placeholder, and links its lines', async () => {
    const raw =
      'Job (48213): Container exited with code 1 (pool box child-pool-3f9a2c7d1e 9b8e7f6a5d4c3b2a, pool_key=ab12cd34ef56ab78, entrypoint=nightly_sync) elapsed=5321ms';
    const link = 'https://console.cloud.google.com/logs/query?project=acme-web';
    const entry = {
      ...line(raw, '2026-11-28T05:00:00.000Z'),
      source: 'google-cloud-logging',
      service: 'gce_instance',
    };
    const { feeder } = feederOf([page([entry], { complete: false }), page([])], {
      source: 'google-cloud-logging',
      name: 'Cloud Logging',
      link,
      resolve: true,
    });
    const read = await feeder.poll(null, signal);
    if (!read.ok) throw new Error(read.error.code);
    const [item] = read.value.items;
    expect(item?.title).toBe(
      untrusted('Cloud Logging · nightly_sync: Container exited with code 1'),
    );
    expect(item?.body).toContain(`[Open in Cloud Logging](${link})`);
    expect(item?.body).toContain(raw);
    expect(item?.body).toContain('grants no authority');
    const quiet = await feeder.poll(read.value.next, signal);
    if (!quiet.ok) throw new Error(quiet.error.code);
    const titles = [...read.value.items, ...quiet.value.items].map((each) => each.title);
    expect(titles).toContain(untrusted('Cloud Logging · nightly_sync: resolved'));
    for (const title of titles) expect(title).not.toMatch(/<|[0-9a-f]{8}|\d{6}/);
  });

  test('passes a source failure through', async () => {
    const failure = {
      code: 'error_docker_unavailable' as const,
      kind: 'unavailable' as const,
      message: 'm',
      fix: 'f',
      retry: 'temporary' as const,
      progress: 'sent_without_answer' as const,
      provider: 'docker',
      operation: 'logs.read',
      vendorCode: undefined,
      target: undefined,
      cause: undefined,
    };
    const feeder = incidentFeeder(
      { read: async () => ({ ok: false, error: failure }) },
      { source: 'docker', name: 'Docker', minSeverity: 'error', dailyCap: 1, windowMinutes: 1 },
    );
    const position: FeedPosition | null = null;
    expect(await feeder.poll(position, signal)).toEqual({ ok: false, error: failure });
  });

  test.each([[{ dailyCap: 0 }], [{ windowMinutes: 0.5 }]])(
    'throws on a bound below one, %o, as a bug',
    (options) => {
      expect(() => feederOf([], options)).toThrow(RangeError);
    },
  );
});
