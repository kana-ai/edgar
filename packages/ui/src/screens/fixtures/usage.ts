import type { Bar } from '#ui/data-display/index';
import type {
  Budget,
  CostLine,
  DayCost,
  LiveRun,
  ModelCost,
  RunCost,
  StageCost,
  UsageChart,
  UsageData,
} from '#ui/screens/usage/index';

const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

/** Spend on each day of November in cents; the 27th is today and still counting. */
const DAILY = [
  840, 6410, 7230, 8680, 7820, 6990, 1230, 680, 8340, 9660, 9120, 10150, 7670, 910, 460, 9430, 9740,
  14230, 15120, 6810, 1120, 710, 9640, 11870, 8410, 7240, 4120,
] as const;

/** Nov 1 2026 is a Sunday. */
const dayCost = (cents: number, i: number, today: number, estimate: number): DayCost => {
  const date = i + 1;
  const last = i === DAILY.length - 1;
  return {
    key: `2026-11-${String(date).padStart(2, '0')}`,
    label: `Nov ${date}`,
    long: `${WEEKDAYS[i % 7] ?? ''}, Nov ${date}`,
    cents: last ? today : cents,
    estimateCents: last ? estimate : 0,
  };
};

const daysWith = (today: number, estimate: number): readonly DayCost[] =>
  DAILY.map((cents, i) => dayCost(cents, i, today, estimate));

const monthChart = (days: readonly DayCost[], notes: boolean): UsageChart => ({
  caption: 'Spend per day, US dollars',
  bars: days.map((d, i): Bar => ({
    key: d.key,
    label: d.label,
    value: d.cents,
    ...(d.estimateCents > 0 ? { estimate: d.estimateCents } : {}),
    ...(notes && i === 18 ? { note: 'Limit reached' } : {}),
  })),
  axis: [
    { index: 0, label: 'Nov 1' },
    { index: 7, label: 'Nov 8' },
    { index: 14, label: 'Nov 15' },
    { index: 21, label: 'Nov 22' },
    { index: 26, label: 'Today' },
  ],
  max: 16000,
  ticks: [0, 4000, 8000, 12000, 16000],
  limit: true,
  drill: true,
});

const BUDGET: Budget = {
  todayCents: 4120,
  todayEstimateCents: 325,
  monthCents: 184630,
  dailyLimitCents: 15000,
  monthlyLimitCents: 300000,
  runLimitCents: 1200,
  dayOfMonth: 27,
  daysInMonth: 30,
  monthEnd: 'Nov 30',
  parkedRun: 'API-35',
};

const MERGED = { state: 'succeeded', label: 'Merged' } as const;
const RUNNING = { state: 'running' } as const;
const PARKED = { state: 'parked' } as const;
const REVIEW = { state: 'waiting', label: 'Ready for review' } as const;
const FAILED = { state: 'failed' } as const;

const run = (
  ticket: string,
  title: string,
  startedBy: string,
  status: RunCost['status'],
  tokens: string,
  cents: number,
  mark: '' | 'estimate' | 'over' = '',
): RunCost => ({
  ticket,
  card: ticket,
  title,
  project: ticket.startsWith('PLAT') ? 'web-app' : ticket.startsWith('web') ? 'web' : 'reports-api',
  started: `Nov ${(cents % 27) + 1} ${String(8 + (cents % 10)).padStart(2, '0')}:${String(cents % 60).padStart(2, '0')}`,
  startedBy,
  status,
  tokens,
  cents,
  estimate: mark === 'estimate',
  overLimit: mark === 'over',
});

/** The first page of the month's runs, costliest first. */
export const USAGE_TOP_RUNS: readonly RunCost[] = [
  run('API-21', 'Rebuild the search index job', 'Sam Ortiz', MERGED, '9.8M / 412K', 1740),
  run('API-35', 'Split the reports query', 'Sam Ortiz', PARKED, '7.1M / 268K', 1204, 'over'),
  run('PLAT-388', 'Split the settings module', 'Ada Park', MERGED, '6.9M / 301K', 1196),
  run('PLAT-405', 'Upgrade the payments SDK', 'Linear', REVIEW, '3.6M / 142K', 640),
  run('API-25', 'Drop the v1 auth endpoints', 'Ada Park', MERGED, '3.4M / 139K', 612),
  run('API-33', 'Rate limit the public API', 'Ada Park', RUNNING, '3.1M / 128K', 560, 'estimate'),
  run('API-29', 'Move the billing job to the new queue', 'Sam Ortiz', FAILED, '2.7M / 109K', 487),
  {
    ...run(
      'PLAT-409',
      'Add an audit log export',
      'Ada Park',
      RUNNING,
      '2.2M / 96K',
      405,
      'estimate',
    ),
    ticket: 'PLAT-409 · revision 2',
    note: 'revision 2',
  },
  {
    ...run('web#13', 'Fix the dark mode toggle flash', 'GitHub issue', MERGED, '2.0M / 88K', 391),
    href: 'https://github.com/acme/web/issues/13',
  },
  run('API-31', 'Cache the pricing table', 'Sam Ortiz', MERGED, '1.9M / 81K', 372),
];

const stage = (
  name: string,
  runsOn: string,
  runs: string,
  tokensIn: string,
  tokensOut: string,
  cents: number,
): StageCost => ({ name, runsOn, runs, tokensIn, tokensOut, cents });

/** Sums to the month, the same ledger as the runs. */
export const USAGE_STAGES: readonly StageCost[] = [
  stage('1. Triage', 'Claude Code', '214', '61.2M', '2.1M', 3820),
  stage('2. Plan', 'Claude Code', '198', '118.4M', '6.9M', 16240),
  stage('3. Implement', 'Claude Code', '189', '402.7M', '17.6M', 87370),
  stage('4. Review', 'Codex, read-only', '204', '231.0M', '9.4M', 51760),
  stage('5. Checks', 'Claude Code', '176', '88.3M', '3.2M', 21430),
  stage('6. Merge', 'Claude Code', '141', '9.6M', '0.4M', 2170),
  stage('Chat, not a run', 'Claude Code', '52 questions', '8.1M', '0.3M', 1840),
];

/** Sums to the month too, split by model instead of stage. */
export const USAGE_MODELS: readonly ModelCost[] = [
  {
    name: 'Claude Sonnet',
    runtime: 'Claude Code',
    usedFor: 'Plan, Implement, Checks, Chat',
    tokensIn: '590.1M',
    tokensOut: '26.4M',
    perRun: '$5.10',
    cents: 102180,
  },
  {
    name: 'GPT-5 Codex',
    runtime: 'Codex, read-only',
    usedFor: 'Review',
    tokensIn: '231.0M',
    tokensOut: '9.4M',
    perRun: '$2.54',
    cents: 51760,
  },
  {
    name: 'Claude Opus',
    runtime: 'Claude Code',
    usedFor: 'Implement, hard tickets',
    tokensIn: '27.5M',
    tokensOut: '1.6M',
    perRun: '$11.94',
    cents: 26870,
  },
  {
    name: 'Claude Haiku',
    runtime: 'Claude Code',
    usedFor: 'Triage, Merge notes',
    tokensIn: '61.2M',
    tokensOut: '2.1M',
    perRun: '$0.18',
    cents: 3820,
  },
];

const line = (
  ticket: string,
  title: string,
  state: CostLine['state'],
  detail: string,
  cents: number,
): CostLine => ({
  ticket,
  title,
  state,
  detail,
  cents,
});

/** Every run on Wednesday, Nov 25, costliest first; sums to the bar's $84.10. */
export const USAGE_NOV_25: readonly CostLine[] = [
  line('API-24', 'Paginate the invoices endpoint', 'succeeded', 'Merged · Ada Park', 1640),
  line('PLAT-392', 'Add SSO for the admin app', 'succeeded', 'Merged · Sam Ortiz', 1425),
  line('PLAT-390', 'Move cron jobs to the scheduler', 'succeeded', 'Merged · Linear', 1310),
  line('API-22', 'Add idempotency keys to refunds', 'failed', 'Failed at Checks · Sam Ortiz', 1220),
  line('WEB-72', 'Lazy-load the charts on Reports', 'succeeded', 'Merged · Lena Roy', 735),
  line('API-23', 'Log slow queries over 500 ms', 'succeeded', 'Merged · Linear', 690),
  line(
    'PLAT-391',
    'Remove the legacy CSV importer',
    'cancelled',
    'Stopped at Review · Ada Park',
    520,
  ),
  line('WEB-71', 'Fix the dark mode toggle flash', 'succeeded', 'Merged · Lena Roy', 410),
  line('WEB-69', 'Tidy the settings page copy', 'succeeded', 'Merged · Lena Roy', 270),
  line('Chat', 'Workspace questions, 14 messages', 'succeeded', 'Not a run', 190),
];

const DAYS = daysWith(BUDGET.todayCents, BUDGET.todayEstimateCents);

/** This month, all projects, Nov 27 at 09:46: $41.20 today of which $3.25 is still an estimate. */
export const USAGE: UsageData = {
  range: 'This month',
  summary: '$1,846.30 · 214 runs',
  runCount: 214,
  totalCents: 184_630,
  budget: BUDGET,
  chart: monthChart(DAYS, true),
  meta: { run: '214', stage: '6 stages and Chat', model: '4', day: '27' },
  runs: { kind: 'top', rows: USAGE_TOP_RUNS, page: { index: 1, size: 10, total: 214 } },
  stages: USAGE_STAGES,
  models: USAGE_MODELS,
  days: DAYS,
  overrun: {
    ticket: 'API-35',
    sub: 'Review, round 3',
    properties: [
      { label: 'Limit', value: '$12 a run, from edgar.toml' },
      { label: 'Spent', value: '$12.04', bad: true },
      { label: 'Stopped at', value: 'Review, round 3, at 09:02' },
      { label: 'Started by', value: 'Sam Ortiz' },
    ],
    notes: [
      'Each review round has added more than it fixed: 2 notes, then 3. Another round is unlikely to settle it.',
      'What to do: stop and split the ticket, or give this run $6 more once. A higher limit for every run is set in Settings.',
    ],
    addLabel: 'Add $6, carry on',
  },
  export: {
    period: 'This month, Nov 1 to 27, all projects',
    stageRows: 2148,
    dayRows: 27,
    columns:
      'date, project, ticket, run, stage, agent, model, tokens_in, tokens_out, rate, cost_usd, settled_at',
    liveStages: 4,
    file: 'edgar-usage-2026-11.csv',
  },
};

/** The first of the month: one day spent, every other day of the month still to come. */
export const USAGE_MONTH_START: UsageData = {
  ...USAGE,
  chart: {
    ...monthChart(DAYS.slice(0, 1), false),
    axis: [{ index: 0, label: 'Today' }],
    slots: 30,
  },
  days: DAYS.slice(0, 1),
};

/** The bars without the "Limit reached" note, as when a day's panel narrows the chart. */
export const USAGE_DAY_OPEN: UsageData = { ...USAGE, chart: monthChart(DAYS, false) };

const NEAR_TODAY = 13840;
const NEAR_DAYS = daysWith(NEAR_TODAY, 410);

/** Today at 92% of $150: what happens at the limit, said before it comes. */
export const USAGE_NEAR_LIMIT: UsageData = {
  ...USAGE,
  summary: '$1,943.50 · 221 runs',
  runCount: 221,
  budget: {
    ...BUDGET,
    todayCents: NEAR_TODAY,
    todayEstimateCents: 410,
    monthCents: 184630 - 4120 + NEAR_TODAY,
  },
  chart: monthChart(NEAR_DAYS, true),
  days: NEAR_DAYS,
  meta: { ...USAGE.meta, run: '221' },
  notice: {
    tone: 'wait',
    lead: 'Today is close to its limit.',
    text: 'At $150, runs that are working finish the stage they are in, then park. New runs wait in line. Nothing is lost; all of it carries on at midnight, Berlin time, or sooner if an Admin raises the limit. #eng-agents was told at 80%.',
  },
};

const REACHED_TODAY = 15184;
const REACHED_DAYS = daysWith(REACHED_TODAY, 0);
/** What today added after the base month lands in Implement, the stage the limit stopped. */
const REACHED_EXTRA = REACHED_TODAY - BUDGET.todayCents;

/** Today's $150 is spent: 3 runs parked after their stage and 2 wait to start. */
export const USAGE_LIMIT_REACHED: UsageData = {
  ...USAGE,
  summary: '$1,956.94 · 223 runs',
  runCount: 223,
  budget: {
    ...BUDGET,
    todayCents: REACHED_TODAY,
    todayEstimateCents: 0,
    monthCents: 184630 + REACHED_EXTRA,
  },
  chart: monthChart(REACHED_DAYS, true),
  days: REACHED_DAYS,
  meta: { ...USAGE.meta, run: '223' },
  stages: USAGE_STAGES.map((s) =>
    s.name === '3. Implement' ? { ...s, cents: s.cents + REACHED_EXTRA } : s,
  ),
  notice: {
    tone: 'bad',
    lead: 'Today’s limit is reached.',
    text: '3 runs parked after their stage and 2 new runs wait. They carry on in the order they stopped at midnight, Berlin time, in 4h 40m, or when an Admin raises the limit.',
    showsHeld: true,
    raise: true,
  },
  held: [
    line('PLAT-412', 'Fix the flaky checkout test', 'parked', 'Parked after Implement', 192),
    line('API-33', 'Rate limit the public API', 'parked', 'Parked after Checks', 560),
    line('PLAT-418', 'Move sessions to the new store', 'parked', 'Parked after Implement', 312),
    line('PLAT-420', 'Remove the unused billing exports', 'pending', 'Waiting to start', 0),
    line('WEB-82', 'Add a CSV button to Reports', 'pending', 'Waiting to start', 0),
  ],
};

const live = (
  ticket: string,
  title: string,
  stageName: string,
  status: LiveRun['status'],
  settledCents: number,
  estimateCents: number,
): LiveRun => ({ ticket, title, stage: stageName, status, settledCents, estimateCents });

const LIVE_ROWS: readonly LiveRun[] = [
  live('PLAT-409', 'Add an audit log export', '4. Review, round 2', RUNNING, 334, 71),
  live('API-33', 'Rate limit the public API', '5. Checks', RUNNING, 466, 94),
  live('PLAT-412', 'Fix the flaky checkout test', '3. Implement', RUNNING, 54, 138),
  live('web#212', 'Load images on Home lazily', '2. Plan', RUNNING, 0, 22),
  live('PLAT-405', 'Upgrade the payments SDK', '6. Merge, waiting', REVIEW, 640, 0),
  live('API-29', 'Move the billing job to the new queue', '5. Checks, failed', FAILED, 487, 0),
  live('API-35', 'Split the reports query', '4. Review, parked', PARKED, 1204, 0),
];

/** Settled today and not listed: today less its estimate less the listed settled amounts. */
const LIVE_REST =
  BUDGET.todayCents -
  BUDGET.todayEstimateCents -
  LIVE_ROWS.reduce((total, r) => total + r.settledCents, 0);

const HOURS = [
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  540,
  1190,
  BUDGET.todayCents - 540 - 1190,
  ...Array.from({ length: 14 }, () => 0),
];

/** Today by hour, with the four working stages still estimated. */
export const USAGE_LIVE: UsageData = {
  ...USAGE,
  range: 'Today',
  summary: '$41.20 · 12 runs',
  runCount: 12,
  chart: {
    caption: 'Spend per hour today, US dollars',
    bars: HOURS.map((cents, hour): Bar => ({
      key: `hour-${hour}`,
      label: `${String(hour).padStart(2, '0')}:00`,
      value: cents,
      ...(hour === 9 ? { estimate: BUDGET.todayEstimateCents, note: 'now' } : {}),
    })),
    axis: [
      { index: 0, label: '00:00' },
      { index: 6, label: '06:00' },
      { index: 12, label: '12:00' },
      { index: 18, label: '18:00' },
      { index: 23, label: '23:00' },
    ],
    max: 4000,
    ticks: [0, 1000, 2000, 3000, 4000],
    limit: false,
    drill: false,
    height: 110,
  },
  meta: { ...USAGE.meta, run: 'Today, 12 runs' },
  runs: { kind: 'live', rows: LIVE_ROWS, rest: { count: 5, cents: LIVE_REST } },
  notice: {
    tone: 'neutral',
    lead: '4 stages are still working.',
    text: 'Their amounts are estimates from the tokens used so far, marked ≈. When a stage ends, the provider’s figure replaces the estimate; it is never added on top.',
  },
};

const NOTHING: UsageData = {
  ...USAGE,
  runCount: 0,
  budget: { ...BUDGET, todayCents: 0, todayEstimateCents: 0, monthCents: 0, parkedRun: undefined },
  runs: { kind: 'top', rows: [], page: { index: 1, size: 10, total: 0 } },
  stages: [],
  models: [],
  days: [],
  overrun: undefined,
};

/** A new workspace: limits set, nothing spent. */
export const USAGE_FIRST_RUN: UsageData = { ...NOTHING, summary: '$0 · 0 runs' };
