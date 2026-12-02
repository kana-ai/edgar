import type { OutputOf } from '@edgar/contracts';
import { describe, expect, test } from 'bun:test';
import { csvOf, dayRunsOf, loadUsage, usageOf, windowOf } from '#web/library/services/usage';
import { accepted, detail, listItem, refused, routedClient, runPage } from '#tests/fixtures/runs';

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
const firstPage = { page: 1, size: 10 } as const;
const clock = { now: new Date('2026-11-28T12:00:00Z'), zone: 'UTC' };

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
  const shown = usageOf(window, answers, [run], firstPage, clock);

  test('fills every day of the month so far, today marked, and says the month and when it was read', () => {
    expect([
      shown.data.range,
      shown.data.summary,
      shown.data.runCount,
      shown.data.days,
      shown.data.chart.bars,
    ]).toEqual([
      'November 2026 · days are UTC days',
      'Updated 12:00 UTC',
      1,
      [
        { key: '2026-11-01', label: 'Nov 1', long: 'Sunday, Nov 1', cents: 300, estimateCents: 0 },
        { key: '2026-11-02', label: 'Nov 2', long: 'Monday, Nov 2', cents: 0, estimateCents: 0 },
        { key: '2026-11-03', label: 'Nov 3', long: 'Tuesday, Nov 3', cents: 125, estimateCents: 0 },
      ],
      [
        { key: '2026-11-01', label: 'Sun, Nov 1', value: 300 },
        { key: '2026-11-02', label: 'Mon, Nov 2', value: 0 },
        { key: '2026-11-03', label: 'Tue, Nov 3', value: 125, today: true },
      ],
    ]);
  });

  test('keeps a column for every day of the month, so the first of a month is not one bar across the chart', () => {
    const first = windowOf(new Date('2026-12-01T12:00:00Z'), 'UTC');
    const opening = { ...answers, days: page([row('2026-12-01', 907)], 1, 907) };
    const chart = usageOf(first, opening, [run], firstPage, clock).data.chart;
    expect([chart.bars.length, chart.slots, shown.data.chart.slots]).toEqual([1, 31, 30]);
  });

  test('carries the total the server summed once, even when the rounded rows add up to another figure', () => {
    const rounded = { ...answers, days: page([row('2026-11-01', 1), row('2026-11-03', 1)], 2, 3) };
    expect(usageOf(window, rounded, [run], firstPage, clock).data.totalCents).toBe(3);
  });

  test('names each costly run by its ticket, marks a live one as an estimate and one past its budget', () => {
    expect([shown.data.runs, shown.runIds]).toEqual([
      {
        kind: 'top',
        rows: [
          {
            ticket: run.ticket,
            card: run.ticket,
            note: undefined,
            href: undefined,
            title: run.title,
            project: 'example',
            started: '09:40',
            startedBy: run.who,
            status: { state: 'running' },
            tokens: '9.8M / 412K',
            cents: 425,
            estimate: true,
            overLimit: true,
          },
        ],
        page: { index: 1, size: 10, total: 1 },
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
      { run: '1', day: '3', stage: '1 stage', model: '1' },
    ]);
  });

  test('shortens a forge ticket, links its stored page, and names a feed starter by its source', () => {
    const issue = detail({
      ticket: 'acme/web#13',
      ticketUrl: 'https://forge.example/acme/web/issues/13',
      who: 'github:acme/web#13',
      sourceName: 'GitHub',
    });
    const table = usageOf(
      window,
      { ...answers, runs: page([row(issue.runId, 90)], 1, 90) },
      [issue],
      firstPage,
      clock,
    );
    expect(table.data.runs).toMatchObject({
      rows: [
        {
          ticket: 'web#13',
          href: 'https://forge.example/acme/web/issues/13',
          startedBy: 'GitHub',
        },
      ],
    });
  });

  test('names every run of one card apart and a run without a card plainly, never by its id', () => {
    const ids = [
      '00000000-0000-4000-8000-00000000000a',
      '00000000-0000-4000-8000-00000000000b',
      '00000000-0000-4000-8000-00000000000c',
    ] as const;
    const [first, second, cardless] = [
      detail({ runId: ids[0], ticket: 'card-12', ticketKey: 'OCT-12' }),
      detail({
        runId: ids[1],
        ticket: 'card-12',
        ticketKey: 'OCT-12',
        source: 'revise',
        revision: 1,
      }),
      detail({ runId: ids[2], ticket: '', source: 'investigate' }),
    ];
    const named = usageOf(
      window,
      {
        ...answers,
        runs: page(
          ids.map((id) => row(id, 100)),
          3,
          300,
        ),
      },
      [first, second, cardless],
      firstPage,
      clock,
    );
    expect([
      named.data.runs.kind === 'top' ? named.data.runs.rows.map((entry) => entry.ticket) : [],
      named.runIds,
    ]).toEqual([
      ['OCT-12', 'OCT-12 · revision 1', 'Scheduled check'],
      { 'OCT-12': ids[0], 'OCT-12 · revision 1': ids[1], 'Scheduled check': ids[2] },
    ]);
  });

  test('carries today and the month into the budget, and no limit for a reader who cannot see them', () => {
    expect([shown.data.budget, shown.data.chart.limit, shown.data.notice]).toEqual([
      {
        todayCents: 125,
        todayEstimateCents: 0,
        monthCents: 425,
        dailyLimitCents: null,
        monthlyLimitCents: null,
        runLimitCents: null,
        limitsHidden: true,
        dayOfMonth: 3,
        daysInMonth: 30,
        monthEnd: 'Nov 30',
      },
      false,
      undefined,
    ]);
  });

  test("draws the workspace's limits, the daily one as a line, and says when new runs wait for one", () => {
    const limits = {
      daily: { capCents: 15000, spentCents: 125 },
      monthly: { capCents: null, spentCents: 425 },
      held: true,
    };
    const capped = usageOf(
      window,
      { ...answers, days: { ...answers.days, limits } },
      [run],
      firstPage,
      clock,
    ).data;
    expect([
      capped.budget.dailyLimitCents,
      capped.budget.monthlyLimitCents,
      capped.budget.limitsHidden,
      capped.chart.limit,
      capped.chart.max,
      capped.notice?.tone,
    ]).toEqual([15000, null, undefined, true, 20000, 'wait']);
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
      if (path.startsWith('/v1/runs?')) {
        const ids = query.get('ids')?.split(',') ?? [];
        return accepted(runPage(ids.map((id) => listItem({ runId: id }))));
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
    const read = asked.filter((path) => path.startsWith('/v1/runs'));
    expect([read, load.usage]).toMatchObject([
      [`/v1/runs?${new URLSearchParams({ ids: keys.slice(200, 215).join(','), limit: '15' })}`],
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

describe('loadUsage, every row from the source', () => {
  test('says Usage is unavailable when a run on the page does not load, instead of dropping its row', async () => {
    const { client } = routedClient((path) => {
      if (path.startsWith('/v1/runs?')) return refused;
      return accepted(page([row(run.runId, 10)], 1, 10));
    });
    const load = await loadUsage(client, new Date('2026-11-03T12:00:00Z'), 'UTC', firstPage);
    expect(load.usage).toEqual({ state: 'loaded', result: { ok: false, error: 'unavailable' } });
  });

  test('says Usage is unavailable when the run list leaves out a run on the page', async () => {
    const { client } = routedClient((path) => {
      if (path.startsWith('/v1/runs?')) return accepted(runPage([]));
      return accepted(page([row(run.runId, 10)], 1, 10));
    });
    const load = await loadUsage(client, new Date('2026-11-03T12:00:00Z'), 'UTC', firstPage);
    expect(load.usage).toEqual({ state: 'loaded', result: { ok: false, error: 'unavailable' } });
  });

  test('reads every page of steps and models, so the tables and the export hold them all', async () => {
    const steps = Array.from({ length: 230 }, (_unused, index) => `step-${index}`);
    const { client } = routedClient((path) => {
      const query = new URL(path, 'http://edgard.test').searchParams;
      if (path.startsWith('/v1/runs?')) return accepted(runPage([listItem({ runId: run.runId })]));
      if (query.get('by') !== 'step') return accepted(page([], 0, 0));
      const rows = query.has('cursor') ? steps.slice(200) : steps.slice(0, 200);
      return accepted({
        ...page(
          rows.map((key) => row(key, 1)),
          230,
          230,
        ),
        nextCursor: query.has('cursor') ? null : 'place-200',
      });
    });
    const load = await loadUsage(client, new Date('2026-11-03T12:00:00Z'), 'UTC', firstPage);
    expect(load.usage).toMatchObject({
      result: { ok: true, value: { meta: { stage: '230 stages' } } },
    });
    expect(
      load.usage.state === 'loaded' && load.usage.result.ok ? load.usage.result.value.stages : [],
    ).toHaveLength(230);
  });
});

describe('dayRunsOf', () => {
  test('reads every run of one day in the zone, costliest first, with who started it', async () => {
    const { client, asked } = routedClient((path) =>
      path.startsWith('/v1/runs?')
        ? accepted(runPage([listItem({ runId: run.runId, title: run.title })]))
        : accepted(page([row(run.runId, 840)], 1, 840)),
    );
    const day = await dayRunsOf(client, '2026-11-25', 'Europe/Paris', clock.now);
    const query = new URL(asked[0] ?? '', 'http://edgard.test').searchParams;
    expect([query.get('from'), query.get('to'), query.get('zone'), query.get('by')]).toEqual([
      '2026-11-25',
      '2026-11-25',
      'Europe/Paris',
      'run',
    ]);
    expect(day).toMatchObject({
      ok: true,
      value: [{ title: run.title, state: 'running', cents: 840 }],
    });
  });

  test('is refused when the runs of the day do not load, instead of dropping their rows', async () => {
    const { client } = routedClient((path) =>
      path.startsWith('/v1/runs?') ? refused : accepted(page([row(run.runId, 840)], 1, 840)),
    );
    expect(await dayRunsOf(client, '2026-11-25', 'UTC', clock.now)).toMatchObject({ ok: false });
  });

  test('is refused when the run list leaves out a run of the day', async () => {
    const { client } = routedClient((path) =>
      path.startsWith('/v1/runs?')
        ? accepted(runPage([]))
        : accepted(page([row(run.runId, 840)], 1, 840)),
    );
    expect(await dayRunsOf(client, '2026-11-25', 'UTC', clock.now)).toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    });
  });

  test('reads the runs of a busy day 100 at a time', async () => {
    const keys = Array.from(
      { length: 150 },
      (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    );
    const { client, asked } = routedClient((path) => {
      if (!path.startsWith('/v1/runs?'))
        return accepted(
          page(
            keys.map((key) => row(key, 10)),
            150,
            1500,
          ),
        );
      const ids = new URL(path, 'http://edgard.test').searchParams.get('ids')?.split(',') ?? [];
      return accepted(runPage(ids.map((id) => listItem({ runId: id }))));
    });
    const day = await dayRunsOf(client, '2026-11-25', 'UTC', clock.now);
    expect(day.ok ? day.value : []).toHaveLength(150);
    expect(
      asked
        .filter((path) => path.startsWith('/v1/runs?'))
        .map((path) => new URL(path, 'http://edgard.test').searchParams.get('limit')),
    ).toEqual(['100', '50']);
  });

  test('is refused when the run list leaves out a run of the day', async () => {
    const { client } = routedClient((path) =>
      path.startsWith('/v1/runs?')
        ? accepted(runPage([]))
        : accepted(page([row(run.runId, 840)], 1, 840)),
    );
    expect(await dayRunsOf(client, '2026-11-25', 'UTC', clock.now)).toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    });
  });

  test('reads the runs of a busy day 100 at a time', async () => {
    const keys = Array.from(
      { length: 150 },
      (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    );
    const { client, asked } = routedClient((path) => {
      if (!path.startsWith('/v1/runs?'))
        return accepted(
          page(
            keys.map((key) => row(key, 10)),
            150,
            1500,
          ),
        );
      const ids = new URL(path, 'http://edgard.test').searchParams.get('ids')?.split(',') ?? [];
      return accepted(runPage(ids.map((id) => listItem({ runId: id }))));
    });
    const day = await dayRunsOf(client, '2026-11-25', 'UTC', clock.now);
    expect(day.ok ? day.value : []).toHaveLength(150);
    expect(
      asked
        .filter((path) => path.startsWith('/v1/runs?'))
        .map((path) => new URL(path, 'http://edgard.test').searchParams.get('limit')),
    ).toEqual(['100', '50']);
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
      clock,
    ).data;
    expect([csvOf(shown, 'day'), csvOf(shown, 'stage')]).toEqual([
      'day,cents\n2026-11-01,300\n2026-11-02,0\n2026-11-03,0\n',
      'step,runs on,runs,tokens in,tokens out,cents\nplan,codex,1,9.8M,412K,300\n',
    ]);
  });
});
