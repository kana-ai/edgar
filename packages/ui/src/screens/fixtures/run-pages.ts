import type { RetryChoice, RunPage } from '#ui/screens/run/index';
import { STAGE_NAMES } from './summaries';
import {
  ATTEMPT_2,
  BUDGET_REACHED,
  MERGE_DONE,
  MERGE_WRITEBACK,
  PUSH_UNKNOWN,
  REVIEW_STOPPED,
  ROUND_1,
} from './steps';
import {
  AUDIT_STAGES,
  AUDIT_STOPPED_STAGES,
  BILLING_STAGES,
  DATEPICKER_STAGES,
  PAYMENTS_MERGED_STAGES,
  PAYMENTS_SECRET_STAGES,
  PAYMENTS_STAGES,
  RELEASE_STAGES,
  REPORTS_STAGES,
  SCROLL_STAGES,
  WEBHOOK_STAGES,
} from './timelines';
import { AUDIT_DIFF, AUDIT_FILES, AUDIT_TURNS, BILLING_CHECKS } from './work';

const cost = (value: string, of = '$12') => ({ label: 'Est. cost', value, suffix: `of ${of}` });

/** PLAT-409 in review round 2, the first round sent back. */
export const AUDIT_RUN: RunPage = {
  id: 'R-2488',
  ticket: 'PLAT-409',
  title: 'Add an audit log export',
  status: { state: 'running' },
  meta: ['started by Ada Park from Linear', 'today 09:20'],
  metrics: [
    { label: 'Time', value: '21m' },
    cost('$4.05'),
    { label: 'Stage', value: '4 of 6' },
    { label: 'Review', value: 'Round 2', suffix: '· 1 sent back' },
  ],
  actions: ['stop'],
  stopNote:
    'PLAT-409 stops during Review, round 2. The code stays on edgar/plat-409, so you can resume it later. Linear gets a comment saying who stopped it.',
  stages: AUDIT_STAGES,
  now: 21 * 60,
  steps: { 'review-1': ROUND_1 },
  counts: { changes: '6 files' },
  changes: {
    files: AUDIT_FILES,
    lines: AUDIT_DIFF,
    note: 'Round 2 is still reviewing these changes',
  },
  transcript: {
    turns: AUDIT_TURNS,
    stages: {
      Implement: { state: 'succeeded', took: '8m 18s' },
      'Review, round 1': { state: 'succeeded', took: '3m 30s' },
      Fix: { state: 'running' },
    },
    note: 'Review round 2 is running',
  },
};

/** The same run seen from its Changes tab, with checks and screenshots counted. */
export const AUDIT_RUN_CHANGES: RunPage = {
  ...AUDIT_RUN,
  metrics: [
    { label: 'Time', value: '21m' },
    cost('$4.05'),
    { label: 'Stage', value: '4 of 6' },
    { label: 'Changes', changes: { added: 268, removed: 18, files: 6 } },
  ],
  counts: { changes: '6 files', checks: '22', screenshots: '3' },
};

/** PLAT-409 just after Stop. */
export const AUDIT_RUN_STOPPED: RunPage = {
  ...AUDIT_RUN,
  status: { state: 'cancelled' },
  meta: ['started by Ada Park from Linear', 'today 09:20', 'stopped 09:41'],
  metrics: [
    { label: 'Time', value: '21m' },
    cost('$4.05'),
    { label: 'Stage', value: '4 of 6 · stopped' },
    { label: 'Review', value: 'Round 2', suffix: '· not finished' },
  ],
  actions: ['rerun', 'resume'],
  stages: AUDIT_STOPPED_STAGES,
  now: undefined,
};

export const DATEPICKER_RUN: RunPage = {
  id: 'R-2482',
  ticket: 'WEB-77',
  title: 'Fix the date picker in Safari',
  status: { state: 'succeeded', label: 'Merged' },
  meta: ['started by Lena Roy', 'today 08:05', 'merged 08:43'],
  metrics: [
    { label: 'Time', value: '38m' },
    cost('$2.31'),
    { label: 'Stage', value: '6 of 6' },
    { label: 'Review', value: '2 rounds', suffix: '· 1 sent back' },
  ],
  actions: ['share', 'rerun'],
  stopNote: '',
  stages: DATEPICKER_STAGES,
  steps: { 'stage-6': MERGE_DONE },
  counts: { changes: '3 files', checks: '22', screenshots: '2' },
};

/** WEB-77 merged, but Linear did not answer the write-back. */
export const DATEPICKER_WRITEBACK_RUN: RunPage = {
  ...DATEPICKER_RUN,
  steps: { 'stage-6': MERGE_WRITEBACK },
};

export const BILLING_RETRY: readonly RetryChoice[] = [
  {
    stage: 5,
    title: 'Retry from Checks',
    description: 'Keeps the code; runs the checks again',
    recommended: true,
  },
  {
    stage: 3,
    title: 'Retry from Implement',
    description: 'Rewrites the change with the error as input',
  },
  { stage: 2, title: 'Retry from Plan', description: 'Starts over; review notes kept' },
];

export const BILLING_RUN: RunPage = {
  id: 'R-2483',
  ticket: 'API-29',
  title: 'Move the billing job to the new queue',
  status: { state: 'failed' },
  meta: ['started by Sam Ortiz', 'today 08:31', 'failed 09:33'],
  metrics: [
    { label: 'Time', value: '1h 02m' },
    cost('$4.87'),
    { label: 'Stage', value: '5 of 6 · failed', tone: 'bad' },
    { label: 'Attempts', value: '2 · 2 failed', tone: 'bad' },
  ],
  actions: ['rerun', 'retry'],
  retry: BILLING_RETRY,
  stopNote: '',
  stages: BILLING_STAGES,
  steps: { 'attempt-2': ATTEMPT_2 },
  counts: { changes: '5 files', checks: '42' },
  checks: BILLING_CHECKS,
};

/** API-29 with a link to the ticket's earlier runs. */
export const BILLING_RUN_HISTORY: RunPage = {
  ...BILLING_RUN,
  meta: [...BILLING_RUN.meta, { text: '3rd run of this ticket', href: '/runs/R-2483/history' }],
};

export const SCROLL_RUN: RunPage = {
  id: 'R-2478',
  ticket: 'WEB-74',
  title: 'Keep the scroll position on back',
  status: { state: 'cancelled' },
  meta: ['started by Lena Roy', 'yesterday 15:58', 'stopped 16:17'],
  metrics: [
    { label: 'Time', value: '19m' },
    cost('$1.12'),
    { label: 'Stage', value: '4 of 6 · stopped' },
    { label: 'Review', value: 'Round 1', suffix: '· not finished' },
  ],
  actions: ['rerun', 'resume'],
  stopNote: '',
  stages: SCROLL_STAGES,
  steps: { 'stage-4': REVIEW_STOPPED },
  counts: { changes: '2 files' },
};

export const WEBHOOK_RUN: RunPage = {
  id: 'R-2486',
  ticket: 'API-27',
  title: 'Retry webhooks with backoff',
  status: { state: 'parked' },
  meta: ['started by Ada Park', 'today 08:58', 'parked 09:07'],
  metrics: [
    { label: 'Time', value: '9m' },
    cost('$2.10'),
    { label: 'Stage', value: '5 of 6 · parked' },
    { label: 'Review', value: 'Round 1', suffix: '· approved' },
  ],
  actions: ['stop'],
  stopNote:
    'API-27 stops while it is parked at Checks. The code stays on edgar/api-27. Linear gets a comment saying who stopped it.',
  stages: WEBHOOK_STAGES,
  now: 9 * 60,
  steps: { push: PUSH_UNKNOWN },
  counts: { changes: '3 files' },
};

export const BILLING_EXPORTS_QUEUED: RunPage = {
  id: 'R-2491',
  ticket: 'PLAT-420',
  title: 'Remove the unused billing exports',
  status: { state: 'pending' },
  meta: ['started from Linear, label added by Lena Roy', 'today 09:44'],
  metrics: [
    { label: 'In line', value: '3m' },
    cost('$0'),
    { label: 'Stage', value: 'Not started' },
    { label: 'Place', value: 'Next', suffix: '· 4 of 4 workers busy' },
  ],
  actions: ['cancel'],
  stopNote: '',
  stages: [],
  steps: {},
  counts: {},
  queue: {
    lead: 'Next in line.',
    text: 'It starts when a worker frees up; API-33 is likely first to finish, in about 10 minutes.',
    stages: { names: STAGE_NAMES, current: -1, tone: 'run' },
  },
};

const PAYMENTS_BASE = {
  id: 'R-2484',
  ticket: 'PLAT-405',
  title: 'Upgrade the payments SDK',
  meta: ['started from Linear, label added by Sam Ortiz', 'today 08:40'],
  stopNote:
    'PLAT-405 stops while it waits for approval. Pull request #1182 stays open. Linear gets a comment saying who stopped it.',
  steps: {},
  counts: { changes: '9 files', checks: '18' },
} as const;

const CHANGES = { label: 'Changes', changes: { added: 214, removed: 38, files: 9 } } as const;

export const PAYMENTS_RUN: RunPage = {
  ...PAYMENTS_BASE,
  status: { state: 'waiting' },
  metrics: [
    { label: 'Time', value: '1h 10m' },
    cost('$6.40'),
    { label: 'Stage', value: '6 of 6 · waiting' },
    CHANGES,
  ],
  actions: ['stop'],
  stages: PAYMENTS_STAGES,
  now: 70 * 60,
};

export const PAYMENTS_MERGED_RUN: RunPage = {
  ...PAYMENTS_RUN,
  status: { state: 'succeeded', label: 'Merged' },
  metrics: [
    { label: 'Time', value: '1h 11m' },
    cost('$6.40'),
    { label: 'Stage', value: '6 of 6' },
    CHANGES,
  ],
  actions: ['share'],
  stages: PAYMENTS_MERGED_STAGES,
  now: 71 * 60,
};

export const PAYMENTS_SECRET_RUN: RunPage = {
  ...PAYMENTS_BASE,
  status: { state: 'waiting' },
  metrics: [
    { label: 'Time', value: '41m' },
    cost('$5.10'),
    { label: 'Stage', value: '5 of 6 · waiting' },
    { label: 'Review', value: '2 rounds', suffix: '· approved' },
  ],
  actions: ['stop'],
  stages: PAYMENTS_SECRET_STAGES,
  now: 41 * 60,
  counts: { changes: '9 files' },
};

export const RELEASE_RUN: RunPage = {
  id: 'R-2492',
  ticket: 'Release',
  title: 'Release api 4.2.0',
  status: { state: 'waiting' },
  meta: ['started by Sam Ortiz from the CLI', 'today 09:11'],
  metrics: [
    { label: 'Time', value: '19m' },
    cost('$0.40', '$5'),
    { label: 'Stage', value: '4 of 4 · waiting' },
    { label: 'Runs in it', value: '3' },
  ],
  actions: ['stop'],
  stopNote: 'The release stops before production. Staging keeps 4.2.0.',
  stages: RELEASE_STAGES,
  now: 19 * 60,
  steps: {},
  counts: {},
};

export const REPORTS_RUN: RunPage = {
  id: 'R-2462',
  ticket: 'API-35',
  title: 'Split the reports query',
  status: { state: 'parked' },
  meta: ['started by Sam Ortiz', 'today 08:10', 'parked 09:02'],
  metrics: [
    { label: 'Time', value: '52m' },
    { label: 'Est. cost', value: '$12.04', suffix: 'of $12', tone: 'bad' },
    { label: 'Stage', value: '4 of 6 · parked' },
    { label: 'Review', value: 'Round 3', suffix: '· 2 sent back' },
  ],
  actions: ['stop'],
  stopNote:
    'API-35 stops at Review, round 3. The code stays on edgar/api-35. Linear gets a comment saying who stopped it.',
  stages: REPORTS_STAGES,
  now: 52 * 60,
  steps: { 'rp-review-3': BUDGET_REACHED },
  counts: { changes: '7 files' },
};
