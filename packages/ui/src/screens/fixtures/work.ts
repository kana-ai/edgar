import type { ChangedFile, Check, DiffLine, HistoryRun, Turn } from '#ui/data-display/index';

export const AUDIT_FILES: readonly ChangedFile[] = [
  { path: 'src/audit/export.ts', added: 118, removed: 12 },
  { path: 'src/audit/export.test.ts', added: 64, removed: 0 },
  { path: 'src/audit/stream.ts', added: 41, removed: 3 },
  { path: 'src/api/routes.ts', added: 9, removed: 2 },
  { path: 'docs/audit.md', added: 22, removed: 0 },
  { path: 'src/audit/types.ts', added: 14, removed: 1 },
];

export const AUDIT_DIFF: Readonly<Record<string, readonly DiffLine[]>> = {
  'src/audit/export.ts': [
    { kind: 'context', number: 12, text: 'export async function exportLog(req: Request) {' },
    { kind: 'remove', number: 13, text: '  const rows = await db.audit.findAll();' },
    { kind: 'remove', number: 14, text: '  return csv(rows);' },
    { kind: 'add', number: 13, text: '  const stream = db.audit.stream({ batch: 500 });' },
    { kind: 'add', number: 14, text: '  return csvStream(stream, { signal: req.signal });' },
    { kind: 'context', number: 15, text: '}' },
    { kind: 'context', number: 16, text: '' },
    { kind: 'context', number: 17, text: 'export function csvStream(rows, opts) {' },
    { kind: 'add', number: 18, text: '  opts.signal.throwIfAborted();' },
  ],
  'src/audit/export.test.ts': [
    { kind: 'add', number: 1, text: 'import { exportLog } from "./export";' },
    { kind: 'add', number: 2, text: '' },
    {
      kind: 'add',
      number: 3,
      text: 'test("an empty audit log exports a header only", async () => {',
    },
  ],
};

/** The payments client diff shown on the approval card. */
export const PAYMENTS_DIFF: readonly DiffLine[] = [
  { kind: 'context', number: 18, text: 'import { Payments } from "@acme/payments";' },
  { kind: 'remove', number: 19, text: 'import { withRetry } from "./retry";' },
  { kind: 'add', number: 19, text: 'const client = new Payments({ retries: 3 });' },
  { kind: 'context', number: 20, text: '' },
  { kind: 'remove', number: 21, text: 'export const charge = withRetry(oldCharge);' },
  { kind: 'add', number: 21, text: 'export const charge = client.charges.create;' },
];

export const BILLING_CHECKS: {
  readonly failed: readonly Check[];
  readonly passed: readonly Check[];
} = {
  failed: [
    {
      id: 'queue-retries',
      name: 'billing/queue.test.ts · retries a failed job 3 times',
      durationSeconds: 11,
      error: '✕ Expected 3 attempts, received 1\n  at queue.test.ts:48',
    },
  ],
  passed: [
    { id: 'queue-more', name: 'billing/queue.test.ts · 11 more', durationSeconds: 38 },
    { id: 'invoice', name: 'billing/invoice.test.ts · 9 tests', durationSeconds: 22 },
    { id: 'webhooks', name: 'api/webhooks.test.ts · 12 tests', durationSeconds: 41 },
    { id: 'types', name: 'Type check', durationSeconds: 62 },
    { id: 'lint', name: 'Lint', durationSeconds: 18 },
    { id: 'format', name: 'Format', durationSeconds: 4 },
    { id: 'build', name: 'Build', durationSeconds: 130 },
    { id: 'migrations', name: 'Migrations up and down', durationSeconds: 90 },
  ],
};

export const AUDIT_TURNS: readonly Turn[] = [
  {
    id: 't1',
    kind: 'model',
    who: 'Claude Code',
    stage: 'Implement',
    text: 'Read export.ts and the audit tables before writing the endpoint.',
    time: '09:24:06',
  },
  {
    id: 't2',
    kind: 'tool',
    who: 'Read',
    stage: 'Implement',
    summary: 'src/audit/export.ts',
    text: 'src/audit/export.ts · 84 lines',
    time: '09:24:11',
    outcome: 'ok',
    took: '120ms',
  },
  {
    id: 't3',
    kind: 'tool',
    who: 'Run',
    stage: 'Implement',
    summary: 'pnpm test audit',
    text: '\x1b[32m✓\x1b[0m src/audit/export.test.ts (12 tests) \x1b[2m412ms\x1b[0m\n\n\x1b[1mTest Files\x1b[0m  \x1b[32m1 passed\x1b[0m (1)\n\x1b[1m     Tests\x1b[0m  \x1b[32m12 passed\x1b[0m (12)',
    time: '09:31:40',
    outcome: 'ok',
    took: '6.2s',
  },
  {
    id: 't4',
    kind: 'model',
    who: 'Codex',
    stage: 'Review, round 1',
    text: 'Two notes. The export loads the whole log in memory; stream it. There is no test for an empty log.',
    time: '09:32:15',
  },
  {
    id: 't5',
    kind: 'model',
    who: 'Claude Code',
    stage: 'Fix',
    text: 'Switched to a 500-row stream and added the empty-log test.',
    time: '09:36:02',
  },
  {
    id: 't6',
    kind: 'tool',
    who: 'Run',
    stage: 'Fix',
    summary: 'pnpm test audit',
    text: '\x1b[32m✓\x1b[0m src/audit/export.test.ts (14 tests) \x1b[2m455ms\x1b[0m\n\n\x1b[1m     Tests\x1b[0m  \x1b[32m14 passed\x1b[0m (14)',
    time: '09:38:27',
    outcome: 'ok',
    took: '6.8s',
  },
];

/** Every run of API-29, newest first, each named by its revision and linked to its page. */
export const BILLING_HISTORY: readonly HistoryRun[] = [
  {
    key: 'R-2483',
    id: 'revision 3',
    href: '/runs/R-2483',
    state: 'failed',
    title: 'This run',
    costCents: 487,
    detail: 'Today 08:31 · failed at Checks, attempt 2',
  },
  {
    key: 'R-2466',
    id: 'revision 2',
    href: '/runs/R-2466',
    state: 'cancelled',
    title: 'Re-run with a note',
    costCents: 240,
    detail: 'Mon 15:02 · stopped by Sam Ortiz at Review · “use the new queue client”',
  },
  {
    key: 'R-2451',
    id: 'revision 1',
    href: '/runs/R-2451',
    state: 'failed',
    title: 'First run',
    costCents: 310,
    detail: 'Mon 10:12 · failed at Checks',
  },
];

/** Every run a Cloud Logging feed started with no card, newest first, each named by when it started. */
export const FEEDER_HISTORY: readonly HistoryRun[] = [
  {
    key: 'R-2490',
    id: '09:44',
    href: '/runs/R-2490',
    state: 'running',
    title: 'Errors in checkout since the last deploy',
    costCents: 38,
    approximate: true,
    detail: 'Today 09:44 · working in Investigate',
  },
  {
    key: 'R-2472',
    id: 'Yesterday 14:02',
    href: '/runs/R-2472',
    state: 'succeeded',
    title: 'Timeouts from the payments API',
    costCents: 121,
    detail: 'Yesterday 14:02 · opened pull request #1190',
  },
];
