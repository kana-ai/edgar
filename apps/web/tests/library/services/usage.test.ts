import type { OutputOf } from '@edgar/contracts';
import { describe, expect, test } from 'bun:test';
import { csvOf, loadUsage, usageOf, windowOf } from '#web/library/services/usage';
import { accepted, detail, refused, routedClient } from '#tests/fixtures/runs';

/**
 * Builds one usage row.
 * @param key The group's key.
 * @param cents Its spend.
 * @param more The fields that differ from a one-run codex plan row.
 * @returns The row.
 */
function row(
  key: string,
  cents: number,
  more: Partial<OutputOf<'usage'>['rows'][number]> = {},
): OutputOf<'usage'>['rows'][number] {
  return {
    key,
    project: null,
    cents,
    inputTokens: 9_800_000,
    outputTokens: 412_000,
    runs: 1,
    runtimes: ['codex'],
    steps: ['plan'],
    ...more,
  };
}

/**
 * Builds a usage page.
 * @param rows The rows.
 * @param count How many groups the window holds.
 * @param totalCents The window's spend.
 * @returns The page.
 */
function page(
  rows: OutputOf<'usage'>['rows'],
  count: number,
  totalCents: number,
): OutputOf<'usage'> {
  return { rows, count, totalCents, nextCursor: null };
}

const window = windowOf(new Date('2026-11-03T12:00:00Z'), 'UTC');
const run = detail({ state: 'running', costCents: 1500, budgetCents: 1200 });
const firstPage = { page: 1, size: 20 } as const;

describe('windowOf', () => {
  test('runs from the first of the month to today', () => {
    expect(window).toEqual({ first: '2026-11-01', today: '2026-11-03' });
  });
});

describe('usageOf', () => {
  const answers = {
    days: page([row('2026-11-01', 300), row('2026-11-03', 125)], 2, 425),
    runs: page([row(run.runId, 425, { project: 'web' })], 1, 425),
    steps: page([row('plan', 425, { runs: 1 })], 1, 425),
    models: page([row('gpt-5', 425, { runs: 2, steps: ['implement', 'plan'] })], 1, 425),
  };
  const shown = usageOf(window, answers, [run], firstPage);

  test('fills every day of the month so far, today included, and counts the runs', () => {
    expect([
      shown.data.summary,
      shown.data.runCount,
      shown.data.days,
      shown.data.chart.bars,
    ]).toEqual([
      '$4.25 · 1 run',
      1,
      [
        { key: '2026-11-01', label: 'Nov 1', long: 'Sunday, Nov 1', cents: 300, estimateCents: 0 },
        { key: '2026-11-02', label: 'Nov 2', long: 'Monday, Nov 2', cents: 0, estimateCents: 0 },
        { key: '2026-11-03', label: 'Nov 3', long: 'Tuesday, Nov 3', cents: 125, estimateCents: 0 },
      ],
      [
        { key: '2026-11-01', label: 'Sun, Nov 1', value: 300 },
        { key: '2026-11-02', label: 'Mon, Nov 2', value: 0 },
        { key: '2026-11-03', label: 'Tue, Nov 3', value: 125 },
      ],
    ]);
  });

  test('names each costly run by its ticket, marks a live one as an estimate and one past its budget', () => {
    expect([shown.data.runs, shown.runIds]).toEqual([
      {
        kind: 'top',
        rows: [
          {
            ticket: run.ticket,
            href: undefined,
            title: run.title,
            startedBy: run.who,
            status: { state: 'running' },
            tokens: '9.8M / 412K',
            cents: 425,
            estimate: true,
            overLimit: true,
          },
        ],
        page: { index: 1, size: 20, total: 1 },
      },
      { [run.ticket]: run.runId },
    ]);
  });

  test('lists steps and models with their runtimes, runs and cost per run', () => {
    expect([shown.data.stages, shown.data.models, shown.data.meta]).toEqual([
      [
        {
          name: 'plan',
          runsOn: 'codex',
          runs: '1',
          tokensIn: '9.8M',
          tokensOut: '412K',
          cents: 425,
        },
      ],
      [
        {
          name: 'gpt-5',
          runtime: 'codex',
          usedFor: 'implement, plan',
          tokensIn: '9.8M',
          tokensOut: '412K',
          perRun: '$2.13',
          cents: 425,
        },
      ],
      { run: '1 run', stage: '1 of 1 steps', model: '1 of 1 models', day: '3 days' },
    ]);
  });

  test('shortens a GitHub ticket, links it, and names a feed starter by its source', () => {
    const issue = detail({ ticket: 'acme/web#13', who: 'github:acme/web#13' });
    const table = usageOf(
      window,
      { ...answers, runs: page([row(issue.runId, 90)], 1, 90) },
      [issue],
      firstPage,
    );
    expect(table.data.runs).toMatchObject({
      rows: [
        {
          ticket: 'web#13',
          href: 'https://github.com/acme/web/issues/13',
          startedBy: 'GitHub issue',
        },
      ],
    });
  });

  test('carries today and the month into the budget, with no workspace limit', () => {
    expect(shown.data.budget).toEqual({
      todayCents: 125,
      todayEstimateCents: 0,
      monthCents: 425,
      dailyLimitCents: null,
      monthlyLimitCents: null,
      runLimitCents: 1200,
      dayOfMonth: 3,
      daysInMonth: 30,
      monthEnd: 'Nov 30',
    });
  });
});

describe('loadUsage', () => {
  test('follows the run pages until the page shown is in hand, and reads only its runs', async () => {
    const keys = Array.from(
      { length: 215 },
      (_unused, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    );
    const empty = page([], 0, 0);
    const { client, asked } = routedClient((path) => {
      const query = new URL(path, 'http://edgard.test').searchParams;
      if (path.startsWith('/v1/runs/')) {
        return accepted(detail({ runId: path.slice('/v1/runs/'.length) }));
      }
      if (query.get('by') !== 'run') return accepted(empty);
      const rows = query.has('cursor') ? keys.slice(200) : keys.slice(0, 200);
      const more = query.has('cursor') ? null : 'place-200';
      return accepted({
        ...page(
          rows.map((key) => row(key, 10)),
          215,
          2150,
        ),
        nextCursor: more,
      });
    });
    const load = await loadUsage(client, new Date('2026-11-03T12:00:00Z'), 'UTC', {
      page: 11,
      size: 20,
    });
    const read = asked.filter((path) => path.startsWith('/v1/runs/'));
    expect([read, load.usage]).toMatchObject([
      keys.slice(200, 215).map((key) => `/v1/runs/${key}`),
      {
        state: 'loaded',
        result: { ok: true, value: { runs: { page: { index: 11, size: 20, total: 215 } } } },
      },
    ]);
  });

  test('says Usage is unavailable when a later run page is refused', async () => {
    const { client } = routedClient((path) => {
      if (path.includes('cursor=')) return refused;
      return accepted({ ...page([row('run-0', 10)], 300, 10), nextCursor: 'place-1' });
    });
    const load = await loadUsage(client, new Date('2026-11-03T12:00:00Z'), 'UTC', {
      page: 2,
      size: 20,
    });
    expect(load.usage).toEqual({ state: 'loaded', result: { ok: false, error: 'unavailable' } });
  });
});

describe('csvOf', () => {
  test('writes the days or the steps as CSV with a header', () => {
    const shown = usageOf(
      window,
      {
        days: page([row('2026-11-01', 300)], 1, 300),
        runs: page([], 0, 300),
        steps: page([row('plan', 300)], 1, 300),
        models: page([], 0, 300),
      },
      [],
      firstPage,
    ).data;
    expect([csvOf(shown, 'day'), csvOf(shown, 'stage')]).toEqual([
      'day,cents\n2026-11-01,300\n2026-11-02,0\n2026-11-03,0\n',
      'step,runs on,runs,tokens in,tokens out,cents\nplan,codex,1,9.8M,412K,300\n',
    ]);
  });
});
