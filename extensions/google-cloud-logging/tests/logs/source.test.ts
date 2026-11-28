import { describe, expect, test } from 'bun:test';
import { logCursor, ok, Secret, type LogQuery } from '@edgar/core';
import { z } from 'zod';
import { listEndpoint, cloudSource } from '../../src/logs/source';
import { fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;
const now = Date.parse('2026-11-28T05:15:00Z');
const tokens = { token: async () => ok(new Secret('ya29.test-token')) };

/**
 * Builds a query with room to spare.
 * @param extra Fields to override.
 * @returns The query.
 */
function query(extra: Partial<LogQuery> = {}): LogQuery {
  return { limit: 100, maxBytes: 1_000_000, signal, ...extra };
}

const Sent = z.object({
  resourceNames: z.array(z.string()),
  filter: z.string(),
  orderBy: z.string(),
  pageSize: z.number(),
  pageToken: z.string().optional(),
});

/**
 * Builds a source over a fake fetcher.
 * @param answers The answers, in order.
 * @param filter The standing filter, if any.
 * @returns The source and what the fetcher received.
 */
function sourceOf(answers: readonly Response[], filter?: string) {
  const fake = replay(answers);
  const options =
    filter === undefined ? { projectId: 'shop-prod-381' } : { projectId: 'shop-prod-381', filter };
  return { source: cloudSource({ options, fetch: fake.fetch, tokens, now: () => now }), fake };
}

describe('cloudSource', () => {
  test('lists entries oldest first from the last minutes, with the token and the filters', async () => {
    const last = Response.json({ entries: [] });
    const { source, fake } = sourceOf(
      [await fixture('entries'), last],
      'resource.type="cloud_run_revision"',
    );
    const result = await source.read(
      query({ minSeverity: 'error', filter: 'textPayload:"timeout"' }),
    );
    const [first, second] = fake.sent.map((sent) => Sent.parse(JSON.parse(sent.body)));
    expect(fake.sent[0]?.url).toBe(listEndpoint);
    expect(fake.sent[0]?.headers.get('authorization')).toBe('Bearer ya29.test-token');
    expect(first).toEqual({
      resourceNames: ['projects/shop-prod-381'],
      filter:
        '(resource.type="cloud_run_revision") AND (textPayload:"timeout") AND timestamp >= "2026-11-28T05:00:00.000Z" AND severity >= ERROR',
      orderBy: 'timestamp asc',
      pageSize: 50,
    });
    expect(second?.pageToken).toBe('EAA4suKu3qnLwbtrSg');
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.entries.map((entry) => [entry.service, entry.severity])).toEqual([
      ['checkout', 'error'],
      ['payments', 'critical'],
      ['gcs_bucket', 'error'],
    ]);
    expect(result.value.complete).toBe(true);
    expect(JSON.parse(result.value.cursor ?? '{}')).toEqual({
      t: '2026-11-28T05:00:02Z',
      i: ['6745a1b2000c3d4e5f6a7b8d', '-x2k9e8d1abc'],
    });
  });

  test('resumes at the cursor timestamp and skips the entries already read there', async () => {
    const { source, fake } = sourceOf([await fixture('entries'), Response.json({})]);
    const cursor = logCursor.parse(
      JSON.stringify({ t: '2026-11-28T05:00:02Z', i: ['6745a1b2000c3d4e5f6a7b8d'] }),
    );
    const result = await source.read(query({ cursor }));
    expect(Sent.parse(JSON.parse(fake.sent[0]?.body ?? '{}')).filter).toBe(
      'timestamp >= "2026-11-28T05:00:02Z"',
    );
    expect(result.ok && result.value.entries.map((entry) => entry.labels['insertId'])).toEqual([
      '6745a1b2000c3d4e5f6a7b8c',
      '-x2k9e8d1abc',
    ]);
    expect(JSON.parse(result.ok ? (result.value.cursor ?? '{}') : '{}')).toEqual({
      t: '2026-11-28T05:00:02Z',
      i: ['6745a1b2000c3d4e5f6a7b8d', '-x2k9e8d1abc'],
    });
  });

  test('stops at the limit and says it is not caught up', async () => {
    const { source, fake } = sourceOf([await fixture('entries')]);
    const result = await source.read(query({ limit: 2 }));
    expect(fake.sent).toHaveLength(1);
    expect(result.ok && result.value.entries).toHaveLength(2);
    expect(result.ok && result.value.complete).toBe(false);
  });

  test('stops at a page the byte budget cut, for the next read to take', async () => {
    const { source, fake } = sourceOf([await fixture('entries'), await fixture('entries')]);
    const size = (await (await fixture('entries')).arrayBuffer()).byteLength;
    const result = await source.read(query({ maxBytes: size + 10 }));
    expect(fake.sent).toHaveLength(2);
    expect(result.ok && result.value.entries).toHaveLength(3);
    expect(result.ok && result.value.bytes).toBe(size + 10);
    expect(result.ok && result.value.complete).toBe(false);
  });

  test('refuses a first page over the whole budget as a bad answer', async () => {
    const { source } = sourceOf([await fixture('entries')]);
    expect(await source.read(query({ maxBytes: 100 }))).toMatchObject({
      ok: false,
      error: { code: 'error_google_logging_bad_answer' },
    });
  });

  test('reports entries it cannot read as a gap', async () => {
    const { source } = sourceOf([
      Response.json({
        entries: [{ insertId: 'a b' }, { insertId: 'ok1', timestamp: '2026-11-28T05:00:00Z' }],
      }),
    ]);
    const result = await source.read(query());
    expect(result.ok && result.value.gaps).toEqual([
      { where: 'project shop-prod-381', reason: 'unreadable' },
    ]);
    expect(result.ok && result.value.entries).toHaveLength(1);
  });

  test.each([
    ['twenty insert ids of sixty characters', 20, 60],
    ['more than twenty entries on one timestamp', 25, 8],
  ])('keeps the cursor within its limit with %s, and reports a gap', async (_case, count, size) => {
    const entries = Array.from({ length: count }, (_unused, index) => ({
      insertId: String(index).padStart(size, 'a'),
      timestamp: '2026-11-28T05:00:00Z',
    }));
    const { source } = sourceOf([Response.json({ entries })]);
    const result = await source.read(query());
    if (!result.ok) throw new Error(result.error.code);
    const cursor = z
      .object({ t: z.string(), i: z.array(z.string()) })
      .parse(JSON.parse(result.value.cursor ?? '{}'));
    expect(result.value.cursor?.length).toBeLessThanOrEqual(1024);
    expect(cursor.i).toEqual(entries.slice(-cursor.i.length).map((entry) => entry.insertId));
    expect(result.value.gaps).toEqual([{ where: 'project shop-prod-381', reason: 'line_limit' }]);
  });

  test('keeps the cursor when nothing new arrived', async () => {
    const { source } = sourceOf([Response.json({})]);
    const cursor = logCursor.parse(JSON.stringify({ t: '2026-11-28T05:00:02Z', i: [] }));
    expect(await source.read(query({ cursor }))).toMatchObject({
      ok: true,
      value: { cursor, entries: [] },
    });
  });

  test('refuses a cursor it did not write without calling Google', async () => {
    const { source, fake } = sourceOf([]);
    const result = await source.read(
      query({ cursor: logCursor.parse('{"t":"yesterday","i":[]}') }),
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_google_logging_cursor_invalid' },
    });
    expect(fake.sent).toHaveLength(0);
  });

  test('passes a vendor failure through', async () => {
    const { source } = sourceOf([await fixture('errors/exhausted')]);
    expect(await source.read(query())).toMatchObject({
      ok: false,
      error: { code: 'error_google_logging_rate_limited', retry: 'temporary' },
    });
  });

  test('maps an answer of the wrong shape to a bad answer', async () => {
    const { source } = sourceOf([Response.json({ entries: 'none' })]);
    expect(await source.read(query())).toMatchObject({
      ok: false,
      error: { code: 'error_google_logging_bad_answer' },
    });
  });
});
