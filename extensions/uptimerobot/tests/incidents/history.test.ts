import { describe, expect, test } from 'bun:test';
import { err, logCursor, ok, type LogQuery, type ProviderError } from '@edgar/core';
import type { Answer, Session } from '../../src/client/rest';
import { historySource } from '../../src/incidents/history';

const signal = new AbortController().signal;
const now = Date.parse('2026-11-28T10:00:00Z');

/** One resolved downtime incident as UptimeRobot's incident list documents it, with made-up ids. */
const resolved = {
  id: '319849971381467712',
  status: 'Resolved',
  type: 'Downtime',
  cause: 1,
  reason: 'Connection Timeout',
  monitor: { id: 800123456, friendlyName: 'Checkout API' },
  commentsCount: 0,
  startedAt: '2026-11-28T08:00:00.000Z',
  resolvedAt: '2026-11-28T08:05:00.000Z',
  duration: 300,
  includeInReports: true,
};

/**
 * Reads once with the given answers.
 * @param answers The bodies or failures, in order.
 * @param extra Query fields to override.
 * @returns The result, the queries sent and the budgets asked.
 */
async function read(answers: readonly unknown[], extra: Partial<LogQuery> = {}) {
  const queries: string[] = [];
  const budgets: (number | undefined)[] = [];
  const queue = [...answers];
  const reader: Session = {
    get: async (_call, path, query, _signal, budget) => {
      queries.push(`${path}?${query.toString()}`);
      budgets.push(budget);
      const next = queue.shift();
      if (typeof next === 'object' && next !== null && 'provider' in next) {
        const failure: ProviderError = { ...limited };
        return err(failure);
      }
      const answer: Answer = { json: next, headers: new Headers(), bytes: 120 };
      return ok(answer);
    },
  };
  const result = await historySource({ session: reader, now: () => now }).read({
    limit: 50,
    maxBytes: 65_536,
    signal,
    ...extra,
  });
  return { result, queries, budgets };
}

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

describe('historySource', () => {
  test('reads the downtime of the last day as error lines, with the text untrusted', async () => {
    const { result, queries, budgets } = await read([{ nextLink: null, data: [resolved] }]);
    expect(queries).toEqual([
      '/incidents?type=Downtime&limit=50&started_after=2026-11-27T10%3A00%3A00.000Z',
    ]);
    expect(budgets).toEqual([65_536]);
    expect(result).toMatchObject({
      ok: true,
      value: {
        entries: [
          {
            source: 'uptimerobot',
            service: 'monitor 800123456',
            timestamp: '2026-11-28T08:00:00.000Z',
            severity: 'error',
            text: 'Checkout API: down, Connection Timeout; back up at 2026-11-28T08:05:00.000Z',
            labels: { monitor: '800123456', incident: '319849971381467712' },
          },
        ],
        cursor: null,
        gaps: [],
        bytes: 120,
        complete: true,
      },
    });
  });

  test('passes the time range and the cursor, and hands back the next cursor', async () => {
    const link = 'https://api.uptimerobot.com/v3/incidents?cursor=MTc4OTA0NTYw&limit=50';
    const cursor = logCursor.parse('Y3Vyc29yLTE');
    const { result, queries } = await read([{ nextLink: link, data: [] }], {
      since: '2026-11-01T00:00:00Z',
      until: '2026-11-02T00:00:00Z',
      cursor,
      limit: 500,
    });
    expect(queries).toEqual([
      '/incidents?type=Downtime&limit=200&started_after=2026-11-01T00%3A00%3A00Z&started_before=2026-11-02T00%3A00%3A00Z&cursor=Y3Vyc29yLTE',
    ]);
    expect(result).toMatchObject({ ok: true, value: { cursor: 'MTc4OTA0NTYw', complete: false } });
  });

  test('drops a next link whose cursor has the wrong shape, and ends the read', async () => {
    const { result } = await read([
      { nextLink: 'https://api.uptimerobot.com/v3/incidents?cursor=a%20b', data: [] },
    ]);
    expect(result).toMatchObject({ ok: true, value: { cursor: null, complete: true } });
  });

  test('reports incidents it cannot read as a gap', async () => {
    const { result } = await read([{ nextLink: null, data: [resolved, { id: 'broken' }] }]);
    expect(result).toMatchObject({
      ok: true,
      value: { gaps: [{ where: 'uptimerobot incidents', reason: 'unreadable' }] },
    });
  });

  test('reads nothing above the error severity', async () => {
    const { result, queries } = await read([], { minSeverity: 'critical' });
    expect(result).toMatchObject({ ok: true, value: { entries: [], complete: true } });
    expect(queries).toHaveLength(0);
  });

  test('refuses a cursor it did not write without calling UptimeRobot', async () => {
    const { result, queries } = await read([], { cursor: logCursor.parse('{"t":1}') });
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_uptimerobot_cursor_invalid' },
    });
    expect(queries).toHaveLength(0);
  });

  test('passes a session failure through', async () => {
    const { result } = await read([limited]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_uptimerobot_rate_limited' } });
  });
});
