import type { RunListItem } from '#ui/data-display/index';
import type { HomeData } from '#ui/screens/home/index';
import type { FilterChoices, RunRow, RunsData } from '#ui/screens/runs/index';

const m = (minutes: number): number => minutes * 60;

/** Runs that wait on a person, as Home lists them. */
export const WAITING: readonly RunListItem[] = [
  {
    key: 'R-2489',
    state: 'waiting',
    ticket: 'PLAT-418',
    title: 'Move sessions to the new store',
    detail: 'Which staging database should it use?',
    chip: { state: 'waiting', label: 'Question' },
    who: 'Ada Park',
    stage: { current: 3, total: 6 },
    costCents: 312,
    elapsedSeconds: m(14),
  },
  {
    key: 'R-2484',
    state: 'waiting',
    ticket: 'PLAT-405',
    title: 'Upgrade the payments SDK',
    detail: 'Pull request #1182 is ready to merge',
    chip: { state: 'waiting', label: 'Approval' },
    who: 'Linear',
    stage: { current: 6, total: 6 },
    costCents: 640,
    elapsedSeconds: m(32),
  },
  {
    key: 'R-2483',
    state: 'failed',
    ticket: 'API-29',
    title: 'Move the billing job to the new queue',
    detail: 'Checks failed twice; retry or stop?',
    chip: { state: 'failed' },
    who: 'Sam Ortiz',
    stage: { current: 5, total: 6 },
    costCents: 487,
    elapsedSeconds: m(60),
  },
  {
    key: 'R-2486',
    state: 'parked',
    ticket: 'API-27',
    title: 'Retry webhooks with backoff',
    detail: 'Worker restarted mid-push; did it land?',
    chip: { state: 'parked' },
    who: 'Ada Park',
    stage: { current: 5, total: 6 },
    costCents: 210,
    elapsedSeconds: m(9),
  },
];

/** The first waiting run once its question is answered: green, about to move to Running. */
export const WAITING_ANSWERED: readonly RunListItem[] = WAITING.map((item, i) =>
  i === 0 ? { ...item, state: 'succeeded', chip: { state: 'succeeded', label: 'Answered' } } : item,
);

export const RUNNING: readonly RunListItem[] = [
  {
    key: 'R-2490',
    state: 'running',
    ticket: 'PLAT-412',
    title: 'Fix the flaky checkout test',
    detail: 'Implement',
    who: 'Sam Ortiz',
    stage: { current: 3, total: 6 },
    costCents: 192,
    elapsedSeconds: m(6),
  },
  {
    key: 'R-2488',
    state: 'running',
    ticket: 'PLAT-409',
    title: 'Add an audit log export',
    detail: 'Review, round 2',
    who: 'Ada Park',
    stage: { current: 4, total: 6 },
    costCents: 405,
    elapsedSeconds: m(21),
  },
  {
    key: 'R-2487',
    state: 'running',
    ticket: 'web#212',
    title: 'Load images on Home lazily',
    detail: 'Plan',
    who: 'GitHub',
    stage: { current: 2, total: 6 },
    costCents: 22,
    elapsedSeconds: m(2),
  },
  {
    key: 'R-2485',
    state: 'running',
    ticket: 'API-33',
    title: 'Rate limit the public API',
    detail: 'Checks',
    who: 'Ada Park',
    stage: { current: 5, total: 6 },
    costCents: 560,
    elapsedSeconds: m(48),
  },
];

const QUEUED: readonly RunListItem[] = [
  {
    key: 'R-2491',
    state: 'pending',
    ticket: 'PLAT-420',
    title: 'Remove the unused billing exports',
    detail: 'Waiting for a worker',
    who: 'Linear',
    stage: { current: 0, total: 6 },
    costCents: 0,
    elapsedSeconds: m(3),
  },
];

const done = (
  key: string,
  ticket: string,
  title: string,
  who: string,
  cents: number,
  minutes: number,
): RunListItem => ({
  key,
  state: 'succeeded',
  ticket,
  title,
  detail: 'Merged',
  who,
  stage: { current: 6, total: 6 },
  costCents: cents,
  elapsedSeconds: m(minutes),
});

const FINISHED: readonly RunListItem[] = [
  done('R-2482', 'WEB-77', 'Fix the date picker in Safari', 'Lena Roy', 231, 38),
  done('R-2481', 'PLAT-401', 'Remove the old feature flags', 'Linear', 140, 24),
  done('R-2480', 'DOC-12', 'Write the API changelog for 4.2', 'Ada Park', 66, 11),
  done('R-2472', 'PLAT-399', 'Move the cron jobs to the scheduler', 'Sam Ortiz', 612, 44),
  done('R-2471', 'API-32', 'Return 429 with a retry hint', 'Ada Park', 533, 37),
  done('R-2470', 'WEB-76', 'Fix the empty state on Usage', 'Lena Roy', 522, 29),
];

export const HOME: HomeData = {
  waiting: WAITING,
  running: RUNNING,
  queued: { items: QUEUED, note: 'next: PLAT-420 · 4 of 4 workers busy' },
  finished: { items: FINISHED, cost: '$21.04' },
};

export const HOME_ANSWERED: HomeData = { ...HOME, waiting: WAITING_ANSWERED };

export const HOME_NOTHING_WAITING: HomeData = { ...HOME, waiting: [] };

export const HOME_EMPTY: HomeData = {
  waiting: [],
  running: [],
  queued: { items: [], note: '' },
  finished: { items: [], cost: '$0' },
};

const row = (
  id: string,
  started: string,
  ticket: string,
  title: string,
  stage: string,
  status: RunRow['status'],
  startedBy: string,
  took?: number,
  cents?: number,
): RunRow => ({
  id,
  started,
  ticket: ticket.includes('#')
    ? { label: ticket, href: `https://github.com/acme/${ticket.replace('#', '/issues/')}` }
    : { label: ticket },
  title,
  stage,
  status,
  startedBy,
  tookSeconds: took,
  costCents: cents,
});

const MERGED = { state: 'succeeded', label: 'Merged' } as const;

/** This week's runs, newest first. */
export const RUN_ROWS: readonly RunRow[] = [
  row(
    'R-2491',
    '09:44',
    'PLAT-420',
    'Remove the unused billing exports',
    'Waiting for a worker',
    { state: 'pending' },
    'Linear',
  ),
  row(
    'R-2490',
    '09:41',
    'PLAT-412',
    'Fix the flaky checkout test',
    '3. Implement',
    { state: 'running' },
    'Sam Ortiz',
    m(6),
    192,
  ),
  row(
    'R-2489',
    '09:33',
    'PLAT-418',
    'Move sessions to the new store',
    '3. Implement',
    { state: 'waiting' },
    'Ada Park',
    m(14),
    312,
  ),
  row(
    'R-2488',
    '09:20',
    'PLAT-409',
    'Add an audit log export',
    '4. Review, round 2',
    { state: 'running' },
    'Ada Park',
    m(21),
    405,
  ),
  row(
    'R-2487',
    '09:12',
    'web#212',
    'Load images on Home lazily',
    '2. Plan',
    { state: 'running' },
    'GitHub issue',
    m(2),
    22,
  ),
  {
    ...row(
      'R-2486',
      '08:58',
      'API-27',
      'Retry webhooks with backoff',
      '5. Checks',
      { state: 'parked' },
      'Ada Park',
      m(9),
      210,
    ),
    ticket: { label: 'API-27', meta: 'revision 2' },
  },
  row(
    'R-2485',
    '08:52',
    'API-33',
    'Rate limit the public API',
    '5. Checks',
    { state: 'running' },
    'Ada Park',
    m(48),
    560,
  ),
  row(
    'R-2484',
    '08:40',
    'PLAT-405',
    'Upgrade the payments SDK',
    '6. Merge',
    { state: 'waiting' },
    'Linear',
    m(32),
    640,
  ),
  row(
    'R-2483',
    '08:31',
    'API-29',
    'Move the billing job to the new queue',
    '5. Checks, attempt 2',
    { state: 'failed' },
    'Sam Ortiz',
    m(62),
    487,
  ),
  row(
    'R-2482',
    '08:05',
    'WEB-77',
    'Fix the date picker in Safari',
    '6. Merge',
    MERGED,
    'Lena Roy',
    m(38),
    231,
  ),
  row(
    'R-2481',
    '07:48',
    'PLAT-401',
    'Remove the old feature flags',
    '6. Merge',
    MERGED,
    'Linear',
    m(24),
    140,
  ),
  row(
    'R-2480',
    '07:30',
    'DOC-12',
    'Write the API changelog for 4.2',
    '6. Merge',
    MERGED,
    'Ada Park',
    m(11),
    66,
  ),
  row(
    'R-2479',
    'Yesterday',
    'API-31',
    'Add request ids to every log line',
    '6. Merge',
    MERGED,
    'Sam Ortiz',
    m(52),
    398,
  ),
  row(
    'R-2478',
    'Yesterday',
    'WEB-74',
    'Keep the scroll position on back',
    '4. Review',
    { state: 'cancelled' },
    'Lena Roy',
    m(19),
    112,
  ),
  row(
    'R-2477',
    'Yesterday',
    'API-30',
    'Look into slow sign-in on staging',
    '1. Triage',
    { state: 'succeeded' },
    'Linear',
    m(4),
    18,
  ),
  row(
    'R-2476',
    'Yesterday',
    'WEB-70',
    'Fix focus order in the share dialog',
    '6. Merge',
    MERGED,
    'Lena Roy',
    m(17),
    94,
  ),
  row(
    'R-2475',
    'Yesterday',
    'PLAT-395',
    'Cache the pricing table for an hour',
    '6. Merge',
    MERGED,
    'Sam Ortiz',
    m(29),
    177,
  ),
  row(
    'R-2474',
    'Mon',
    'web#208',
    'Document the retry settings',
    '6. Merge',
    MERGED,
    'GitHub',
    m(9),
    41,
  ),
  row(
    'R-2473',
    'Mon',
    'API-25',
    'Drop the v1 auth endpoints',
    '6. Merge',
    MERGED,
    'Ada Park',
    m(74),
    612,
  ),
];

const COUNTS = { all: 128, queued: 1, running: 4, waiting: 3, failed: 1 } as const;

export const RUNS: RunsData = {
  rows: RUN_ROWS,
  counts: COUNTS,
  summary: '128 runs',
  page: { index: 1, size: 20, total: 128 },
};

/** Page 6 of 16, so the pager shows a gap on both sides of the current page. */
export const RUNS_MIDDLE_PAGE: RunsData = {
  ...RUNS,
  summary: '312 runs',
  page: { index: 6, size: 20, total: 312 },
};

export const RUNS_FAILED_TAB: RunsData = {
  ...RUNS,
  rows: RUN_ROWS.filter((r) => r.status.state === 'failed'),
  summary: '1 run',
  page: { index: 1, size: 20, total: 1 },
};

export const RUNS_NO_MATCH: RunsData = {
  ...RUNS,
  rows: [],
  summary: 'No runs',
  page: { index: 1, size: 20, total: 0 },
};

/** A page past the last run, as an old link can ask for. */
export const RUNS_PAST_END: RunsData = {
  ...RUNS,
  rows: [],
  page: { index: 9, size: 20, total: 128 },
};

export const RUNS_NONE: RunsData = {
  rows: [],
  summary: 'No runs',
  page: { index: 1, size: 20, total: 0 },
};

/** What each Runs filter offers. */
export const RUNS_CHOICES: FilterChoices = {
  project: [
    'api',
    'billing',
    'data',
    'docs',
    'infra',
    'mobile',
    'payments',
    'platform',
    'search',
    'web',
  ].map((slug) => ({ value: slug, label: slug })),
  startedBy: [
    { value: 'me', label: 'Me' },
    { value: 'lena@example.com', label: 'lena@example.com' },
    { value: 'sam@example.com', label: 'sam@example.com' },
  ],
  stage: [
    { value: 'waiting', label: 'Waiting on a person' },
    { value: 'running', label: 'Running' },
    { value: 'queued', label: 'Queued' },
  ],
  repository: [{ value: 'acme/web', label: 'acme/web' }],
  when: [
    { value: '24h', label: 'Last 24 hours' },
    { value: '7d', label: 'Last 7 days' },
    { value: '30d', label: 'Last 30 days' },
  ],
};
