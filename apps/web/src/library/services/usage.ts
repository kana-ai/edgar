import type { Client, Outcome, OutputOf, Refusal } from '@edgar/contracts';
import { formatCents } from '@edgar/ui/data-display';
import type {
  Budget,
  CostLine,
  DayCost,
  ExportGrain,
  ModelCost,
  Remote,
  RunCost,
  StageCost,
  UsageChart,
  UsageData,
  UsageNotice,
} from '@edgar/ui/screens';
import type { UsagePaging } from '#web/library/rules/address';
import { dayOf } from '#web/library/rules/format';
import { remoteOf } from '#web/library/rules/outcome';
import { starterOf, statusOf, ticketOf, whenOf } from '#web/library/rules/runs';

type Page = OutputOf<'usage'>;
type Row = Page['rows'][number];
type Run = OutputOf<'runsList'>['runs'][number];

/** The moment the page is drawn and the zone its clocks are shown in. */
type Clock = { readonly now: Date; readonly zone: string };

/** The days Usage covers: the first of this month to today, in the shown zone. */
export type UsageWindow = { readonly first: string; readonly today: string };

/** The four pages Usage reads for the window: by day, run, step and model. */
export type UsageAnswers = {
  readonly days: Page;
  readonly runs: Page;
  readonly steps: Page;
  readonly models: Page;
};

/** Usage's data, and the run behind each ticket the runs table names. */
export type UsageShown = {
  readonly data: UsageData;
  readonly runIds: Readonly<Record<string, string>>;
};

/** Usage for the page, and the run behind each ticket shown. */
export type UsageLoad = {
  readonly usage: Remote<UsageData, 'unavailable'>;
  readonly runIds: Readonly<Record<string, string>>;
};

const fullPage = 200;
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const short = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' });
const long = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long' });

const monthName = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'long',
  year: 'numeric',
});

/**
 * Names the month a day falls in.
 * @param day The day as `YYYY-MM-DD`.
 * @returns "November 2026".
 */
function monthOf(day: string): string {
  return monthName.format(noonOf(day));
}

/**
 * Writes when the figures were read, on the clock of the zone shown.
 * @param clock The moment and zone.
 * @returns "19:20 UTC", "20:20 GMT+1".
 */
function updatedOf(clock: Clock): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: clock.zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  }).format(clock.now);
}

/**
 * Reads a calendar day as noon UTC, so its labels never slip a day.
 * @param day The day as `YYYY-MM-DD`.
 * @returns The moment.
 */
function noonOf(day: string): Date {
  return new Date(`${day}T12:00:00Z`);
}

/**
 * Finds this month so far in a zone.
 * @param now The moment the page is drawn.
 * @param zone The zone days are counted in.
 * @returns The first of the month and today.
 */
export function windowOf(now: Date, zone: string): UsageWindow {
  const today = dayOf(now, zone);
  return { first: `${today.slice(0, 8)}01`, today };
}

/**
 * Lists every day of the window, today included, with its spend, none where nothing was spent.
 * @param window The window.
 * @param days The spend by day.
 * @returns The days, oldest first.
 */
function daysOf(window: UsageWindow, days: Page): readonly DayCost[] {
  const spent = new Map(days.rows.map((entry) => [entry.key, entry.cents]));
  const count = Number(window.today.slice(8));
  return Array.from({ length: count }, (_unused, index) => {
    const key = `${window.first.slice(0, 8)}${String(index + 1).padStart(2, '0')}`;
    const moment = noonOf(key);
    const label = short.format(moment);
    return {
      key,
      label,
      long: `${long.format(moment)}, ${label}`,
      cents: spent.get(key) ?? 0,
      estimateCents: 0,
    };
  });
}

/**
 * Counts the days of a day's month.
 * @param day The day, as YYYY-MM-DD.
 * @returns 28 to 31.
 */
function daysInMonth(day: string): number {
  return new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate();
}

/**
 * Draws the spend per day with a round top and a tick halfway, and the daily limit as a line when one is set.
 * @param days The days of the window.
 * @param today The day the window ends on.
 * @param dailyCap The daily limit in cents, or null without one.
 * @returns The chart.
 */
function chartOf(days: readonly DayCost[], today: string, dailyCap: number | null): UsageChart {
  const highest = Math.max(100, dailyCap ?? 0, ...days.map((day) => day.cents));
  const step = 10 ** Math.floor(Math.log10(highest));
  const max = Math.ceil(highest / step) * step;
  return {
    caption: 'Spend by day',
    bars: days.map((day) => ({
      key: day.key,
      label: `${weekday.format(noonOf(day.key))}, ${day.label}`,
      value: day.cents,
      ...(day.key === today ? { today: true } : {}),
    })),
    axis: days.flatMap((day, index) => (index % 7 === 0 ? [{ index, label: day.label }] : [])),
    max,
    ticks: [0, max / 2, max],
    limit: dailyCap !== null,
    slots: daysInMonth(today),
    drill: true,
  };
}

/**
 * Writes a group's tokens the way the tables read them.
 * @param entry The row.
 * @returns Tokens in and out, compact.
 */
function tokensOf(entry: Row) {
  return {
    tokensIn: compact.format(entry.inputTokens),
    tokensOut: compact.format(entry.outputTokens),
  };
}

/**
 * Names each run on the page by its short ticket, "No card" when it has none, and a count after the first run of the same name, so revisions of one card stay apart; the Card cell shows the short name and the revision apart, and the status says what the run came to.
 * @param rows The run rows, costliest first.
 * @param runs The runs read for them.
 * @param clock The moment and zone Started is written in.
 * @returns The table rows and the run behind each name.
 */
function runsOf(
  rows: readonly Row[],
  runs: readonly Run[],
  clock: Clock,
): { readonly table: readonly RunCost[]; readonly runIds: UsageShown['runIds'] } {
  const named: Record<string, string> = {};
  const seen = new Map<string, number>();
  const table = rows.flatMap((entry) => {
    const run = runs.find((candidate) => candidate.runId === entry.key);
    if (run === undefined) return [];
    const link = ticketOf(run);
    const name = link.label === '' ? 'No card' : link.label;
    const base = link.meta === undefined ? name : `${name} · ${link.meta}`;
    seen.set(base, (seen.get(base) ?? 0) + 1);
    const count = seen.get(base) ?? 1;
    const ticket = count === 1 ? base : `${base} · ${count}`;
    named[ticket] = run.runId;
    const { tokensIn, tokensOut } = tokensOf(entry);
    return [
      {
        ticket,
        card: name,
        note: link.meta,
        href: link.href,
        title: run.title,
        project: run.project,
        started: whenOf(run.createdAt, clock.now, clock.zone),
        startedBy: starterOf(run.who),
        status: statusOf(run),
        tokens: `${tokensIn} / ${tokensOut}`,
        cents: entry.cents,
        estimate: run.state === 'running' || run.state === 'claimed',
        overLimit:
          run.budgetCents !== null && run.costCents !== null && run.costCents >= run.budgetCents,
      },
    ];
  });
  return { table, runIds: named };
}

/**
 * Carries today and the month into the budget row, beside the workspace's daily and monthly limits from edgar.toml. A reader who does not see every project gets no limits, and the row says nothing of them. A run's own cap shows on its row and its Run page. shortcut: the share sets the day and the month in the display zone against caps the engine counts in UTC, so near midnight it can differ from what the engine enforces; read `spentCents` once a page shows the caps apart.
 * @param window The window.
 * @param days The days of the window.
 * @param total The month's spend.
 * @param limits The workspace's limits, absent for a reader who does not see every project.
 * @returns The budget.
 */
function budgetOf(
  window: UsageWindow,
  days: readonly DayCost[],
  total: number,
  limits: Page['limits'],
): Budget {
  const [year, month] = [Number(window.today.slice(0, 4)), Number(window.today.slice(5, 7))];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    todayCents: days.at(-1)?.cents ?? 0,
    todayEstimateCents: 0,
    monthCents: total,
    dailyLimitCents: limits?.daily.capCents ?? null,
    monthlyLimitCents: limits?.monthly.capCents ?? null,
    runLimitCents: null,
    ...(limits === undefined ? { limitsHidden: true } : {}),
    dayOfMonth: days.length,
    daysInMonth,
    monthEnd: short.format(
      noonOf(`${window.today.slice(0, 8)}${String(daysInMonth).padStart(2, '0')}`),
    ),
  };
}

/**
 * Says that new runs wait because the workspace reached a spend limit.
 * @param limits The workspace's limits, absent for a reader who does not see every project.
 * @returns The notice, or undefined while no run waits for a limit.
 */
function heldOf(limits: Page['limits']): UsageNotice | undefined {
  if (limits?.held !== true) return undefined;
  return {
    tone: 'wait',
    lead: 'New runs wait.',
    text: 'The workspace reached its spend limit. Runs that have not started begin when the day or month turns, or once the limit is raised.',
  };
}

/**
 * Maps a step row onto the stages table and a model row onto the models table.
 * @param answers The pages read.
 * @returns The two tables.
 */
function breakdownOf(answers: UsageAnswers): {
  readonly stages: readonly StageCost[];
  readonly models: readonly ModelCost[];
} {
  return {
    stages: answers.steps.rows.map((entry) => ({
      name: entry.key,
      runsOn: entry.runtimes.join(', '),
      runs: String(entry.runs),
      ...tokensOf(entry),
      cents: entry.cents,
    })),
    models: answers.models.rows.map((entry) => ({
      name: entry.key,
      runtime: entry.runtimes.join(', '),
      usedFor: entry.steps.join(', '),
      ...tokensOf(entry),
      perRun: formatCents(Math.round(entry.cents / Math.max(entry.runs, 1))),
      cents: entry.cents,
    })),
  };
}

/**
 * Maps this month's pages and one page of runs onto the Usage screen.
 * @param window The window.
 * @param answers The pages by day, step and model, and the runs of the page shown.
 * @param runs The runs read for the run rows.
 * @param paging The page of runs shown and its size.
 * @param clock The moment and zone run times are written in.
 * @returns The screen's data and the run behind each ticket.
 */
export function usageOf(
  window: UsageWindow,
  answers: UsageAnswers,
  runs: readonly Run[],
  paging: UsagePaging,
  clock: Clock,
): UsageShown {
  const days = daysOf(window, answers.days);
  const { table, runIds } = runsOf(answers.runs.rows, runs, clock);
  const { stages, models } = breakdownOf(answers);
  const total = answers.days.totalCents;
  const count = answers.runs.count;
  const budget = budgetOf(window, days, total, answers.days.limits);
  const data: UsageData = {
    range: `${monthOf(window.today)} · days are ${clock.zone} days`,
    summary: `Updated ${updatedOf(clock)}`,
    runCount: count,
    totalCents: total,
    budget,
    chart: chartOf(days, window.today, budget.dailyLimitCents),
    notice: heldOf(answers.days.limits),
    meta: {
      run: String(count),
      day: String(days.length),
      stage: `${stages.length} ${stages.length === 1 ? 'stage' : 'stages'}`,
      model: String(models.length),
    },
    runs: {
      kind: 'top',
      rows: table,
      page: { index: paging.page, size: paging.size, total: count },
    },
    stages,
    models,
    days,
    export: {
      period: `This month, ${days[0]?.label ?? ''} to ${days.at(-1)?.label ?? ''}, all projects`,
      stageRows: stages.length,
      dayRows: days.length,
      columns: 'day or step, runs on, runs, tokens in, tokens out, cents',
      liveStages: 0,
      file: `edgar-usage-${window.today.slice(0, 7)}.csv`,
    },
  };
  return { data, runIds };
}

/**
 * Writes the days or the steps of the page as CSV, the export Usage offers.
 * @param data Usage's data.
 * @param grain Days or steps.
 * @returns The CSV text with its header.
 */
export function csvOf(data: UsageData, grain: ExportGrain): string {
  const lines =
    grain === 'day'
      ? ['day,cents', ...data.days.map((day) => `${day.key},${day.cents}`)]
      : [
          'step,runs on,runs,tokens in,tokens out,cents',
          ...data.stages.map((stage) =>
            [stage.name, stage.runsOn, stage.runs, stage.tokensIn, stage.tokensOut, stage.cents]
              .map((cell) => (String(cell).includes(',') ? `"${cell}"` : String(cell)))
              .join(','),
          ),
        ];
  return `${lines.join('\n')}\n`;
}

/**
 * Reads the window's spend in one grouping, page after page, until it holds `wanted` rows or the last page.
 * @param client The client for this request.
 * @param span The window.
 * @param by The grouping.
 * @param wanted How many rows are needed, from the first.
 * @returns The rows read with the window's count and total, or the refusal.
 */
async function pagesOf(
  client: Client,
  span: { readonly from: string; readonly to: string; readonly zone: string },
  by: 'run' | 'step' | 'model',
  wanted: number,
): Promise<Outcome<Page>> {
  const first = await client.call('usage', { ...span, by, limit: fullPage });
  if (!first.ok) return first;
  let rows = first.value.rows;
  let cursor = first.value.nextCursor;
  while (cursor !== null && rows.length < wanted) {
    const next = await client.call('usage', { ...span, by, limit: fullPage, cursor });
    if (!next.ok) return next;
    rows = [...rows, ...next.value.rows];
    cursor = next.value.nextCursor;
  }
  return { ok: true, value: { ...first.value, rows, nextCursor: null } };
}

/**
 * Reads the window's spend by run, costliest first, until the page shown is in hand, then keeps only that page.
 * @param client The client for this request.
 * @param span The window.
 * @param paging The page shown and its size.
 * @returns The page of runs with the window's count and total, or the refusal.
 */
async function runPageOf(
  client: Client,
  span: { readonly from: string; readonly to: string; readonly zone: string },
  paging: UsagePaging,
): Promise<Outcome<Page>> {
  const start = (paging.page - 1) * paging.size;
  const read = await pagesOf(client, span, 'run', start + paging.size);
  if (!read.ok) return read;
  return {
    ok: true,
    value: { ...read.value, rows: read.value.rows.slice(start, start + paging.size) },
  };
}

/** The refusal when the run list leaves out a run that a usage row names, so no row is dropped silently. */
const leftOut: Refusal = { code: 'unavailable', message: 'A run behind this usage did not load.' };

/** The most run ids the run list takes in one call. */
const idsPerCall = 100;

/**
 * Reads the runs behind run rows, up to 100 in each list call, one call after another.
 * @param client The client for this request.
 * @param rows The run rows, each keyed by its run id.
 * @returns The runs, or the refusal, also when the list leaves out a run.
 */
async function runsNamed(client: Client, rows: readonly Row[]): Promise<Outcome<readonly Run[]>> {
  const runs: Run[] = [];
  for (let start = 0; start < rows.length; start += idsPerCall) {
    const part = rows.slice(start, start + idsPerCall);
    const listed = await client.call('runsList', {
      ids: part.map((entry) => entry.key).join(','),
      limit: part.length,
    });
    if (!listed.ok) return listed;
    runs.push(...listed.value.runs);
  }
  return runs.length === rows.length ? { ok: true, value: runs } : { ok: false, error: leftOut };
}

/**
 * Reads this month's usage by day, every step and model, one page of runs by spend, and the runs on that page in one list call, for the Usage screen; any refusal, or a run the list leaves out, makes the whole page unavailable, so no row is dropped silently.
 * @param client The client for this request.
 * @param now The moment the page is drawn.
 * @param zone The zone days are counted in.
 * @param paging The page of runs shown and its size.
 * @returns The screen's data and the run behind each ticket.
 */
export async function loadUsage(
  client: Client,
  now: Date,
  zone: string,
  paging: UsagePaging,
): Promise<UsageLoad> {
  const window = windowOf(now, zone);
  const span = { from: window.first, to: window.today, zone };
  const [days, runs, steps, models] = await Promise.all([
    client.call('usage', { ...span, by: 'day', limit: 31 }),
    runPageOf(client, span, paging),
    pagesOf(client, span, 'step', Number.POSITIVE_INFINITY),
    pagesOf(client, span, 'model', Number.POSITIVE_INFINITY),
  ]);
  if (!days.ok || !runs.ok || !steps.ok || !models.ok) {
    return { usage: { state: 'loaded', result: { ok: false, error: 'unavailable' } }, runIds: {} };
  }
  const named = await runsNamed(client, runs.value.rows);
  if (!named.ok) {
    return { usage: { state: 'loaded', result: { ok: false, error: 'unavailable' } }, runIds: {} };
  }
  const shown = usageOf(
    window,
    { days: days.value, runs: runs.value, steps: steps.value, models: models.value },
    named.value,
    paging,
    { now, zone },
  );
  return { usage: remoteOf({ ok: true, value: shown.data }), runIds: shown.runIds };
}

/**
 * Reads every run that spent on one day, costliest first, for the day panel, its runs read 100 at a time; a refused page, or a run the list leaves out, refuses the day, so no row is dropped silently.
 * @param client The client for this request.
 * @param day The day, `YYYY-MM-DD` in the zone.
 * @param zone The zone days are counted in.
 * @param now The moment the panel is drawn.
 * @returns The day's runs with their cost, or the refusal.
 */
export async function dayRunsOf(
  client: Client,
  day: string,
  zone: string,
  now: Date,
): Promise<Outcome<readonly CostLine[]>> {
  const rows = await pagesOf(client, { from: day, to: day, zone }, 'run', Number.POSITIVE_INFINITY);
  if (!rows.ok) return rows;
  const runs = await runsNamed(client, rows.value.rows);
  if (!runs.ok) return runs;
  return {
    ok: true,
    value: runsOf(rows.value.rows, runs.value, { now, zone }).table.map((line) => ({
      ticket: line.ticket,
      title: line.title,
      state: line.status.state,
      detail: line.startedBy,
      cents: line.cents,
    })),
  };
}
