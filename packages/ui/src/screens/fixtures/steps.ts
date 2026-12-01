import type { StepDetail, StepRequest } from '#ui/screens/run/index';

/** A review step's model requests: one on the workspace key, one on the requester's own key, one on another member's subscription that was cut short. */
export const STEP_REQUESTS: readonly StepRequest[] = [
  {
    time: '09:41',
    model: 'claude-sonnet-5-5',
    tokens: { input: 18_400, output: 1_210, cacheRead: 12_000, cacheWrite: 2_400 },
    costMicroUsd: 54_300,
    complete: true,
    paidBy: { kind: 'workspace' },
  },
  {
    time: '09:43',
    model: 'claude-sonnet-5-5',
    tokens: { input: 21_900, output: 1_640, cacheRead: 18_400, cacheWrite: 0 },
    costMicroUsd: 61_700,
    complete: true,
    paidBy: { kind: 'own', owner: 'ada@example.com' },
  },
  {
    time: '09:44',
    model: 'claude-sonnet-5-5',
    tokens: { input: 900, output: 330, cacheRead: 0, cacheWrite: 0 },
    costMicroUsd: 5_100,
    complete: false,
    paidBy: { kind: 'lent', owner: 'grace@example.com' },
  },
];

export const ROUND_1: StepDetail = {
  tile: { tone: 'bad', mark: 'alert' },
  title: 'Review, round 1',
  sub: 'Review · took 3m 30s',
  status: { state: 'failed', label: 'Changes asked' },
  properties: [
    { label: 'Ran on', value: 'Codex, read-only' },
    { label: 'Started', value: '+11m 30s' },
    { label: 'Took', value: '3m 30s' },
    { label: 'Tokens', value: '41,200 in · 3,180 out' },
    { label: 'Est. cost', value: '$0.62' },
  ],
  blocks: [
    {
      kind: 'well',
      label: 'Notes',
      copy: true,
      lines: [
        { text: '1. export.ts: stream rows instead of' },
        { text: '   loading the whole log at once.' },
        { text: '2. Add a test for an empty audit log.' },
      ],
    },
    {
      kind: 'well',
      label: 'Fixed in',
      copy: false,
      lines: [{ text: 'Fix the 2 review notes · +18m 24s', tone: 'muted' }],
    },
  ],
};

/** A planning step whose plan, list and output run long, so each opens clamped behind Show more. */
export const PLAN_STEP: StepDetail = {
  tile: { tone: 'model', mark: 'model' },
  title: 'Plan the export',
  sub: 'Plan · took 2m 10s',
  status: { state: 'succeeded', label: 'Planned' },
  properties: [
    { label: 'Ran on', value: 'Claude, read-only' },
    { label: 'Took', value: '2m 10s' },
    { label: 'Est. cost', value: '$0.12' },
  ],
  blocks: [
    {
      kind: 'text',
      lead: 'Plan:',
      text: 'Add an export button to the audit log page that downloads the filtered rows as CSV. The export streams rows from the database in pages of 500, so a log with a million entries never sits in memory at once. Each row keeps the time in UTC, the actor, the action and the target, in that order, with a header line. The button is disabled while an export runs and shows its progress beside it. Large exports run in the background and the file arrives by email once it is ready, with a link that expires after 24 hours. An empty log exports a file with only the header line. Tests cover the empty log, one page, many pages and a failed page in the middle.',
    },
    {
      kind: 'list',
      items: [
        { text: 'Add the export route under /audit/export.' },
        { text: 'Stream rows in pages of 500.' },
        { text: 'Write the CSV header and rows.' },
        { text: 'Disable the button while an export runs.' },
        { text: 'Send large exports by email.' },
        { text: 'Expire the link after 24 hours.' },
        { text: 'Test the empty log.' },
        { text: 'Test a failed page in the middle.' },
      ],
    },
    {
      kind: 'well',
      label: 'Files to change',
      copy: true,
      lines: Array.from({ length: 16 }, (_, i) => ({ text: `src/audit/export/part-${i + 1}.ts` })),
    },
    { kind: 'text', quiet: true, text: 'Planned from PLAT-409 and the audit log code.' },
  ],
};

export const MERGE_DONE: StepDetail = {
  tile: { tone: 'stage', mark: 6 },
  title: 'Merge',
  sub: 'Stage 6 · took 4m',
  status: { state: 'succeeded', label: 'Merged' },
  properties: [
    { label: 'Approved by', value: 'Ada Park, for Lena Roy' },
    { label: 'At', value: 'Today, 08:43' },
    { label: 'Pull request', value: '#1179 into main' },
    { label: 'Written back', value: 'WEB-77 moved to Done' },
  ],
  blocks: [
    {
      kind: 'text',
      text: 'Approval came from Home 3 minutes after the checks passed. The reviewer’s round 2 notes are on the pull request.',
    },
  ],
};

export const MERGE_WRITEBACK: StepDetail = {
  ...MERGE_DONE,
  properties: [
    { label: 'Approved by', value: 'Ada Park, for Lena Roy' },
    { label: 'Pull request', value: '#1179 into main' },
    { label: 'Written back', value: 'Waiting for Linear', state: 'waiting' },
  ],
  blocks: [
    {
      kind: 'text',
      text: 'Linear didn’t answer at 08:43. EDGAR keeps the update (move WEB-77 to Done, with a comment) and sends it once Linear is back. It is sent once, never twice.',
    },
    { kind: 'text', quiet: true, text: 'Tried 3 times · next try in 2 minutes' },
    { kind: 'actions', actions: [{ id: 'writeback-now', label: 'Try now' }] },
  ],
};

export const ATTEMPT_2: StepDetail = {
  tile: { tone: 'bad', mark: 'test' },
  title: 'Attempt 2: queue tests',
  sub: 'Checks · took 11m',
  status: { state: 'failed' },
  properties: [
    { label: 'Started', value: '+51m' },
    { label: 'Took', value: '11m' },
    { label: 'Command', value: 'pnpm test billing', mono: true },
    { label: 'Exit code', value: '1' },
  ],
  blocks: [
    {
      kind: 'well',
      label: 'Output',
      copy: true,
      lines: [
        { text: 'billing/queue.test.ts', tone: 'muted' },
        { text: '✕ retries a failed job 3 times', tone: 'bad' },
        { text: '  Expected 3 attempts, received 1' },
        { text: '  at queue.test.ts:48', tone: 'muted' },
        { text: '' },
        { text: '41 passed, 1 failed', tone: 'muted' },
      ],
    },
    {
      kind: 'text',
      lead: 'What to do:',
      text: 'the new queue reads its retry count from a setting that is not deployed yet. Retry from Checks once it is, or stop the run.',
    },
  ],
};

export const REVIEW_STOPPED: StepDetail = {
  tile: { tone: 'stage', mark: 4 },
  title: 'Review',
  sub: 'Stage 4 · stopped after 5m',
  status: { state: 'cancelled' },
  properties: [
    { label: 'Stopped by', value: 'Lena Roy' },
    { label: 'At', value: 'Yesterday, 16:17' },
    { label: 'Reason', value: 'Waiting for the new design in WEB-75' },
    { label: 'Written back', value: 'WEB-74 moved to Blocked' },
  ],
  blocks: [
    {
      kind: 'text',
      text: 'Resume picks up at Review with the code as it was. Re-run starts a new run linked to this one.',
    },
  ],
};

export const PUSH_UNKNOWN: StepDetail = {
  tile: { tone: 'wait', mark: 'branch' },
  title: 'Push the branch',
  sub: 'Checks · +7m 36s',
  status: { state: 'parked', label: 'Outcome unknown' },
  properties: [
    { label: 'Worker', value: 'Restarted at 09:07' },
    { label: 'Command', value: 'git push origin edgar/api-27', mono: true },
    { label: 'Call key', value: 'api-27:push:1', mono: true },
  ],
  blocks: [
    {
      kind: 'text',
      text: 'The worker restarted while this push was running, so EDGAR can’t tell whether it landed. It won’t guess on a step that changes something outside.',
    },
    {
      kind: 'text',
      lead: 'What to do:',
      text: 'look at the branch on GitHub. If the commit is there, carry on. If not, push again.',
      link: { text: 'the branch on GitHub', href: 'https://github.com/acme/api/tree/edgar/api-27' },
    },
    {
      kind: 'actions',
      actions: [
        { id: 'push-again', label: 'Push again' },
        { id: 'carry-on', label: 'It landed, carry on', primary: true },
      ],
    },
  ],
};

export const BUDGET_REACHED: StepDetail = {
  tile: { tone: 'wait', mark: 'model' },
  title: 'Budget reached',
  sub: 'Review, round 3',
  status: { state: 'parked' },
  properties: [
    { label: 'Budget', value: '$12 a run, from edgar.toml' },
    { label: 'Spent', value: '$12.04' },
    { label: 'Stopped at', value: 'Review, round 3, at 09:02' },
  ],
  blocks: [
    {
      kind: 'text',
      text: 'Each review round has added more than it fixed: 2 notes, then 3. Another round is unlikely to settle it.',
    },
    {
      kind: 'text',
      lead: 'What to do:',
      text: 'stop and split the ticket, or give this run $6 more once.',
    },
    {
      kind: 'actions',
      actions: [
        { id: 'stop', label: 'Stop run' },
        { id: 'add-budget', label: 'Add $6, carry on', primary: true },
      ],
    },
  ],
};

/** A step that asked a person how to go on: what it asked, and the button that opens the question. */
export const ASKED_STEP: StepDetail = {
  tile: { tone: 'wait', mark: 'alert' },
  title: 'Asked how to go on',
  sub: 'Verify',
  status: { state: 'waiting' },
  properties: [{ label: 'Started', value: '+38m 12s' }],
  blocks: [
    { kind: 'text', lead: 'Asked:', text: 'Should I try one more round, or stop?' },
    {
      kind: 'actions',
      actions: [{ id: 'answer', label: 'Answer the question', primary: true }],
    },
  ],
};
