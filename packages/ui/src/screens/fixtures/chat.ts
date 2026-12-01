import type {
  Banner,
  Block,
  ChatMessage,
  ChatThread,
  Mention,
  Receipt,
  ThreadFooter,
  ThreadDay,
  ThreadList,
  ThreadRow,
  ToolCallRow,
  ToolGroup,
} from '#ui/screens/chat/index';
import { STAGING_QUESTION } from './decide';

/** Thread list. */

const P409: ThreadRow = {
  ticket: 'PLAT-409',
  run: 'R-2488',
  state: 'running',
  title: 'Add an audit log export',
  line: 'Review, round 2',
  time: '09:42',
  unread: true,
};
const P418: ThreadRow = {
  ticket: 'PLAT-418',
  run: 'R-2489',
  state: 'waiting',
  title: 'Move sessions to the new store',
  line: 'Asks which staging database to use',
  time: '09:30',
  unread: true,
};
const P412: ThreadRow = {
  ticket: 'PLAT-412',
  run: 'R-2490',
  state: 'running',
  title: 'Fix the flaky checkout test',
  line: 'Implement',
  time: '09:38',
};
const P405: ThreadRow = {
  ticket: 'PLAT-405',
  run: 'R-2484',
  state: 'waiting',
  title: 'Upgrade the payments SDK',
  line: 'Needs approval to merge #1182',
  time: '09:12',
};
const LIVE: readonly ThreadRow[] = [P409, P412, P418, P405];

const [API29, WEB77, WEB74, API31] = [
  {
    ticket: 'API-29',
    run: 'R-2483',
    state: 'failed',
    title: 'Move the billing job to the new queue',
    line: 'Failed at Checks, attempt 2',
    time: '08:51',
  },
  {
    ticket: 'WEB-77',
    run: 'R-2482',
    state: 'succeeded',
    label: 'Merged',
    title: 'Fix the date picker in Safari',
    line: 'Merged #1179',
    time: '08:43',
  },
  {
    ticket: 'WEB-74',
    run: 'R-2476',
    state: 'cancelled',
    title: 'Keep the scroll position on back',
    line: 'Stopped by Lena Roy',
    time: '17:20',
  },
  {
    ticket: 'API-31',
    run: 'R-2471',
    state: 'succeeded',
    label: 'Merged',
    title: 'Add request ids to every log line',
    line: 'Merged #1171',
    time: '11:05',
  },
] as const satisfies readonly ThreadRow[];

const OLDER: readonly ThreadDay[] = [
  { label: 'Yesterday', rows: [WEB74] },
  { label: 'Tuesday', rows: [API31] },
];

/**
 * Builds the thread list: the workspace row, today's run threads, then older days.
 * @param last The workspace thread's newest line.
 * @param today Today's run threads, newest first.
 * @param older The days before today.
 * @returns The list.
 */
const list = (
  last = 'This week the billing tickets cost $16.77',
  today: readonly ThreadRow[] = [...LIVE, API29, WEB77],
  older: readonly ThreadDay[] = OLDER,
): ThreadList => ({
  workspace: { last, time: '09:42' },
  days: [{ label: 'Today', rows: today }, ...older],
});

export const CHAT_THREADS = list();
export const CHAT_THREADS_STREAMING = list('Today’s top three by cost are PLAT-405');
export const CHAT_THREADS_STOPPED = list('Stopped by you');
export const CHAT_THREADS_FAILED = list('This reply didn’t finish');
export const CHAT_THREADS_LIMIT = list('Not started: today’s limit is reached');
export const CHAT_THREADS_FIRST: ThreadList = {
  workspace: { last: 'No questions yet', time: '' },
  days: [],
};
export const CHAT_THREADS_NO_MATCH: ThreadList = { ...CHAT_THREADS, days: [] };

/** PLAT-409 moved to Implement a moment ago. */
export const CHAT_THREADS_STEER = list(undefined, [
  { ...P409, line: 'Implement', time: '09:44', unread: false },
  P412,
  P418,
  P405,
  API29,
  WEB77,
]);
export const CHAT_THREADS_QUESTION = list(undefined, [
  P409,
  P412,
  { ...P418, unread: false },
  P405,
  API29,
  WEB77,
]);
export const CHAT_THREADS_ANSWERED = list(undefined, [
  { ...P418, state: 'running', line: 'Working again', time: '09:45', unread: false },
  P409,
  P412,
  P405,
  API29,
  WEB77,
]);
export const CHAT_THREADS_RETENTION = list(
  undefined,
  [...LIVE, API29, WEB77],
  [
    { label: 'Yesterday', rows: [WEB74] },
    {
      label: 'Fri 28 Aug',
      rows: [
        {
          ticket: 'PLAT-301',
          run: 'R-2391',
          state: 'cancelled',
          title: 'Remove the legacy CSV exports',
          line: 'Past retention',
          time: '16:02',
        },
      ],
    },
  ],
);

/** Message helpers. */

const mine = (id: string, text: string, time: string, receipt?: Receipt): ChatMessage => ({
  kind: 'mine',
  id,
  text,
  time,
  receipt,
});
const agent = (
  id: string,
  name: string,
  meta: string,
  blocks: readonly Block[],
  state?: 'writing' | 'working',
): ChatMessage => ({ kind: 'agent', id, name, meta, blocks, state });
const text = (t: string): Block => ({ kind: 'text', text: t });
const divider = (id: string, t: string): ChatMessage => ({ kind: 'divider', id, text: t });
const files = (names: readonly (readonly [string, string])[]): readonly ToolCallRow[] =>
  names.map(([name, meta]) => ({ kind: 'file', name, meta }));
const tool = (id: string, summary: string, took: string, groups: readonly ToolGroup[]): Block => ({
  kind: 'tool',
  id,
  summary,
  took,
  groups,
});
const running = (id: string, summary: string, took: string): Block => ({
  kind: 'tool',
  id,
  summary,
  took,
  running: true,
  groups: [],
});
const read = (
  id: string,
  summary: string,
  took: string,
  names: readonly (readonly [string, string])[],
): Block => tool(id, summary, took, [{ title: summary, took, calls: files(names) }]);

export const WORKSPACE_PLACEHOLDER =
  'Ask about runs, spend, code or tickets. # mentions a ticket or run';
export const RUN_PLACEHOLDER =
  'Tell the agent something. It reads it during the turn that is running';

/** Workspace thread. */

const LEDGER_TODAY = read('t-ledger', 'Read the usage ledger', '1s', [
  ['usage ledger · today', '61 entries'],
]);

const WS_ANSWER: readonly ChatMessage[] = [
  mine('m1', 'Is anything waiting on me?', '09:40'),
  agent('a1', 'EDGAR', '09:40', [
    text(
      'Two things. `PLAT-418` asks which staging database to use, and `PLAT-405` needs your approval to merge #1182. Both are first on Home.',
    ),
  ]),
  mine('m2', 'What did the billing work cost this week, and why did API-29 fail?', '09:42'),
  agent('a2', 'EDGAR', '09:42', [
    read('t-runs', 'Read 3 runs and the usage ledger', '2s', [
      ['runs/R-2483', 'Failed'],
      ['runs/R-2466', 'Stopped'],
      ['runs/R-2451', 'Failed'],
      ['usage ledger · this week', '412 entries'],
    ]),
    text('This week the billing tickets cost **$16.77** over 4 runs:'),
    {
      kind: 'costs',
      rows: [
        {
          state: 'failed',
          run: 'R-2483',
          ticket: 'API-29',
          text: 'Failed at Checks, attempt 2 · today',
          cents: 487,
        },
        {
          state: 'cancelled',
          run: 'R-2466',
          ticket: 'API-29',
          text: 'Stopped at Review · Mon',
          cents: 240,
        },
        {
          state: 'failed',
          run: 'R-2451',
          ticket: 'API-29',
          text: 'Failed at Checks · Mon',
          cents: 310,
        },
        {
          state: 'waiting',
          run: 'R-2484',
          ticket: 'PLAT-405',
          text: 'Waiting for merge approval · today',
          cents: 640,
        },
      ],
    },
    text(
      '`API-29` failed at Checks both times for one reason: the new queue reads its retry count from a setting that is not deployed yet, so `billing/queue.test.ts:48` sees 1 attempt instead of 3. Retry from Checks once the setting is out.',
    ),
    { kind: 'note', text: 'From the usage ledger and the runs above · this answer cost $0.03' },
  ]),
];

const workspace = (
  messages: readonly ChatMessage[],
  spend = 'This thread, est. **$0.38**',
): Extract<ChatThread, { kind: 'workspace' }> => ({
  kind: 'workspace',
  spend,
  messages,
  examples: [
    'What did we spend this week, by project?',
    'Why did the last run of API-29 fail?',
    'Which open tickets touch acme/web?',
  ],
});

export const CHAT_WORKSPACE = workspace(WS_ANSWER);
export const CHAT_FIRST_VISIT: ChatThread = { ...workspace([]), spend: undefined };

/** The workspace thread as a person who is no Admin sees it: no spend, and no cost beside an answer. */
export const CHAT_WORKSPACE_WITHOUT_COSTS: ChatThread = {
  ...workspace(
    WS_ANSWER.map((message) => (message.kind === 'agent' ? { ...message, meta: '' } : message)),
  ),
  spend: undefined,
};

/** A thread that spans two days: yesterday's question under its day, then today's. */
export const CHAT_DAYS = workspace([
  divider('d-yesterday', 'Yesterday'),
  mine('m0', 'Did the nightly checks pass?', '18:02'),
  agent('a0', 'EDGAR', '$0.01', [
    read('t-checks', 'Read 2 runs', '1s', [
      ['runs/R-2470', 'Succeeded'],
      ['runs/R-2471', 'Succeeded'],
    ]),
    text('Yes. Both nightly runs passed their checks, and `API-31` merged at 17:55.'),
  ]),
  divider('d-today', 'Today'),
  ...WS_ANSWER,
]);

/** The question just sent and Edgar still thinking about it. */
export const CHAT_THINKING = workspace([
  divider('d-today', 'Today'),
  ...WS_ANSWER,
  mine('m3', 'Which runs cost the most today?', '09:44'),
  agent('a3', 'EDGAR', '', [], 'working'),
]);

/** What a sent question turns into once Edgar answers: the sources it read, the answer and its cost. */
export const CHAT_REPLY: readonly Block[] = [
  LEDGER_TODAY,
  text(
    'Today’s top three by cost are `PLAT-405` at $6.40, `API-33` at $5.60 and `API-29` at $4.87.',
  ),
];

const TOP_THREE =
  'Today’s top three by cost are `PLAT-405` at $6.40, `API-33` at $5.60 and `API-29` at $4.87. Together they are 40% of today’s $41.20. PLAT-405 spent most of its money in Review, where round 1 asked for two changes and';

export const CHAT_STREAMING = workspace([
  mine('m3', 'Which runs cost the most today?', '09:44'),
  agent('a3', 'EDGAR', '09:44', [LEDGER_TODAY, text(TOP_THREE)], 'writing'),
]);

export const CHAT_STOPPED = workspace([
  mine('m3', 'Which runs cost the most today?', '09:44'),
  agent('a3', 'EDGAR', '09:44', [
    LEDGER_TODAY,
    text(TOP_THREE),
    {
      kind: 'state',
      tone: 'stopped',
      lead: 'Stopped by you at 09:45.',
      text: 'What was written stays. Ask again to carry on; this part cost $0.01.',
    },
  ]),
]);

export const CHAT_REPLY_FAILED = workspace([
  mine('m2', 'What did the billing work cost this week, and why did API-29 fail?', '09:42'),
  agent('a2', 'EDGAR', '09:42', [
    text(
      'This week the billing tickets cost $16.77 over 4 runs. `API-29` failed at Checks both times.',
    ),
  ]),
  mine('m3', 'Which runs cost the most today?', '09:44'),
  agent('a3', 'EDGAR', '09:44', [
    LEDGER_TODAY,
    {
      kind: 'state',
      tone: 'failed',
      lead: 'This reply didn’t finish.',
      text: 'The model provider stopped answering at 09:44 and EDGAR gave up after a minute. Your question is kept; Retry asks it again for about $0.02.',
      retry: true,
    },
  ]),
]);

export const CHAT_LIMIT = workspace(
  [
    ...WS_ANSWER,
    mine('m4', 'Draft a plan for splitting the reports query.', '15:12'),
    agent('a4', 'EDGAR', '15:12', [
      {
        kind: 'state',
        tone: 'limit',
        lead: 'Not started.',
        text: 'Today’s limit was reached at 15:08, so new turns wait. Running turns finish.',
      },
    ]),
  ],
  'Today **$150.00** of $150',
);

/** A drawn screenshot: a date picker that opens past the right edge of the page. */
const SAFARI_PICKER = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 150"><rect width="240" height="150" fill="#f4f4f5"/><rect width="240" height="18" fill="#e8e8ea"/><rect x="18" y="34" width="110" height="16" rx="4" fill="#fff" stroke="#d4d4d8"/><g transform="translate(150 56)"><rect width="130" height="92" rx="6" fill="#fff" stroke="#d4d4d8"/><g fill="#ececef">' +
    Array.from(
      { length: 28 },
      (_, i) =>
        `<rect x="${8 + (i % 7) * 17}" y="${8 + Math.floor(i / 7) * 20}" width="12" height="14" rx="2"${i === 17 ? ' fill="#0a6fd6"' : ''}/>`,
    ).join('') +
    '</g></g></svg>',
)}`;

export const CHAT_SCREENSHOT = workspace([
  mine('m1', 'Is anything waiting on me?', '09:40'),
  agent('a1', 'EDGAR', '09:40', [
    text(
      'Two things. `PLAT-418` asks which staging database to use, and `PLAT-405` needs your approval to merge #1182.',
    ),
  ]),
  {
    kind: 'mine',
    id: 'm5',
    text: 'This picker still opens off screen on the billing page in Safari 18. Did WEB-77 cover this page?',
    time: '09:47',
    image: {
      src: SAFARI_PICKER,
      alt: 'Screenshot: a date picker that opens past the right edge',
      progress: 0.64,
    },
    receipt: { kind: 'sending', text: 'Sending · uploading safari-picker.png, 64% of 1.2 MB' },
  },
]);

/** Run threads. */

const SIX_FILES: ToolGroup = {
  title: 'Read 6 files',
  took: '3s',
  calls: files([
    ['src/audit/export.ts', '84 lines'],
    ['src/audit/export.test.ts', '61 lines'],
    ['src/audit/stream.ts', '40 lines'],
    ['src/api/routes.ts', '212 lines'],
    ['src/audit/types.ts', '18 lines'],
    ['docs/audit.md', '35 lines'],
  ]),
};

const unitTests = (took: string, passed: number): ToolGroup => ({
  title: 'Ran the unit tests',
  took,
  calls: [
    {
      kind: 'command',
      name: 'pnpm test audit',
      meta: 'exit 0',
      output: [
        { text: 'src/audit/export.test.ts', muted: true },
        { text: '✓ streams 500 rows at a time' },
        { text: '✓ writes the header row first' },
        { text: '✓ returns an empty file for an empty log' },
        { text: `${passed} passed · 2.1s`, muted: true },
      ],
    },
  ],
});

const H409: readonly ChatMessage[] = [
  divider('d409', 'R-2488 started 09:20 · from Linear, label added by Ada Park'),
  agent('p409', 'Planner', 'Plan · 09:23', [
    read('t-plan409', 'Read 14 files in acme/api', '6s', [
      ['src/audit/log.ts', '126 lines'],
      ['src/audit/types.ts', '18 lines'],
      ['src/audit/store.ts', '94 lines'],
      ['src/audit/filters.ts', '57 lines'],
      ['src/api/routes.ts', '212 lines'],
      ['src/api/auth.ts', '88 lines'],
      ['src/api/csv.ts', '42 lines'],
      ['src/admin/export.ts', '73 lines'],
      ['src/db/audit.ts', '66 lines'],
      ['src/db/stream.ts', '51 lines'],
      ['tests/audit/log.test.ts', '104 lines'],
      ['tests/api/routes.test.ts', '187 lines'],
      ['docs/api.md', '240 lines'],
      ['docs/admin.md', '96 lines'],
    ]),
    text(
      'Plan: one export endpoint that streams the audit log as CSV, a test for each filter, and a page in docs/audit.md. 4 changes in 1 repository.',
    ),
  ]),
];

const R1_NOTES = agent('r409', 'Reviewer', 'Review, round 1 · 09:35', [
  text(
    'Two notes: stream the rows instead of loading the whole log, and add a test for an empty log. Sent back to Implement.',
  ),
]);

const IMPL_START = agent('i409', 'Implementer', 'Implement · 09:24', [
  tool('t-six', 'Read 6 files', '3s', [SIX_FILES]),
  text(
    'Writing the export endpoint in `src/audit/export.ts`. It returns the audit log as CSV, filtered by date.',
  ),
]);

const run = (line: string, messages: readonly ChatMessage[]): ChatThread => ({
  kind: 'run',
  line,
  messages,
});

const STEER_MESSAGES: readonly ChatMessage[] = [
  ...H409,
  IMPL_START,
  mine('m409', 'Name the file audit-<date>.csv and put a header row first.', '09:31', {
    kind: 'read',
    text: 'Read by the agent at 09:31, during Implement',
  }),
  agent('i409b', 'Implementer', 'Implement · 09:31', [
    text(
      'Done: the file is now audit-2026-11-27.csv and the first row names each column. The test checks the header too.',
    ),
    tool('t-edit', 'Edited 2 files · Ran the unit tests · 12 passed', '1m 06s', [
      {
        title: 'Edited 2 files',
        took: '2s',
        calls: files([
          ['src/audit/export.ts', '+14 −3'],
          ['src/audit/export.test.ts', '+9'],
        ]),
      },
      unitTests('1m 04s', 12),
    ]),
  ]),
];

export const CHAT_STEER = run(
  '**3. Implement** · started by Ada Park from Linear · 11m · $2.40 of $12',
  STEER_MESSAGES,
);

/** A run thread where nobody has asked anything yet. */
export const CHAT_RUN_EMPTY = run(
  '**3. Implement** · started by Ada Park from Linear · 11m · $2.40 of $12',
  [],
);

export const CHAT_STEER_WAITING = run(
  '**3. Implement** · started by Ada Park from Linear · 8m · $1.71 of $12',
  [
    ...H409,
    IMPL_START,
    agent(
      'i409w',
      'Implementer',
      'Implement · 09:27',
      [running('t-run', 'Running the unit tests', '40s so far')],
      'working',
    ),
    mine('m409w', 'Use the workspace time zone for the dates in the file.', '09:28', {
      kind: 'waiting',
      text: 'Sent 09:28 · read when the unit tests finish, still in this turn',
    }),
  ],
);

const H418: readonly ChatMessage[] = [
  divider('d418', 'R-2489 started 09:12 · from Linear, label added by Ada Park'),
  agent('p418', 'Planner', 'Plan · 09:16', [
    read('t-plan418', 'Read 22 files in acme/api and acme/web', '9s', [
      ['acme/api src/sessions/store.ts', '142 lines'],
      ['acme/api src/sessions/redis.ts', '97 lines'],
      ['acme/api src/sessions/types.ts', '31 lines'],
      ['acme/api src/sessions/cookie.ts', '58 lines'],
      ['acme/api src/sessions/expire.ts', '44 lines'],
      ['acme/api src/db/pool.ts', '63 lines'],
      ['acme/api src/db/migrate.ts', '118 lines'],
      ['acme/api migrations/0041_sessions.sql', '22 lines'],
      ['acme/api migrations/0042_session_index.sql', '9 lines'],
      ['acme/api src/auth/login.ts', '134 lines'],
      ['acme/api src/auth/logout.ts', '41 lines'],
      ['acme/api src/config/stores.ts', '36 lines'],
      ['acme/api tests/sessions/store.test.ts', '176 lines'],
      ['acme/api tests/auth/login.test.ts', '152 lines'],
      ['acme/web src/session/client.ts', '71 lines'],
      ['acme/web src/session/refresh.ts', '48 lines'],
      ['acme/web src/session/storage.ts', '39 lines'],
      ['acme/web src/auth/guard.tsx', '62 lines'],
      ['acme/web src/auth/sign-in.tsx', '118 lines'],
      ['acme/web src/api/fetch.ts', '84 lines'],
      ['acme/web tests/session/client.test.ts', '93 lines'],
      ['acme/web docs/sessions.md', '57 lines'],
    ]),
    text(
      'Plan: copy sessions into the new store in batches, read from both for a day, then switch. 4 changes in 2 repositories.',
    ),
  ]),
];

const question = (answered?: string): ChatMessage =>
  agent('i418', 'Implementer', 'Implement · 09:31', [
    read('t-store', 'Read the session store and 2 migrations', '4s', [
      ['src/sessions/store.ts', '142 lines'],
      ['migrations/0041_sessions.sql', '22 lines'],
      ['migrations/0042_session_index.sql', '9 lines'],
    ]),
    text(
      'The migration and its rollback are written. Before the dry run I need a database that has the sessions table.',
    ),
    { kind: 'question', question: STAGING_QUESTION, answered },
  ]);

export const CHAT_QUESTION = run(
  '**3. Implement** · waiting on you 14m · started by Ada Park from Linear · $3.12 of $12',
  [...H418, question()],
);

export const CHAT_ANSWERED = run(
  '**3. Implement** · working again · started by Ada Park from Linear · $3.14 of $12',
  [
    ...H418,
    question('staging-eu-2'),
    agent(
      'i418b',
      'Implementer',
      'Implement · 09:46',
      [
        text('Using staging-eu-2. Starting the dry run on 2.1 million sessions.'),
        running('t-dry', 'Running the dry run', '12s so far'),
      ],
      'working',
    ),
  ],
);

export const CHAT_FINISHED = run(
  '**Merged #1179** at 08:43 · started by Lena Roy · 38m · $2.31 of $12',
  [
    divider('d77', 'R-2482 started 08:05 · by Lena Roy'),
    agent('r77', 'Reviewer', 'Review, round 1 · 08:19', [
      text(
        'One note: the focus order in the picker skips the month buttons. Sent back to Implement.',
      ),
    ]),
    agent('i77', 'Implementer', 'Fix · 08:24', [
      tool('t-fix', 'Edited src/ui/date-picker.tsx · Ran the browser tests', '4m 30s', [
        {
          title: 'Edited 1 file',
          took: '3s',
          calls: files([['src/ui/date-picker.tsx', '+11 −6']]),
        },
        {
          title: 'Ran the browser tests',
          took: '4m 27s',
          calls: [
            {
              kind: 'command',
              name: 'pnpm test:browser date-picker',
              meta: 'exit 0',
              output: [
                { text: 'Safari 17, Safari 18, Chrome 131', muted: true },
                { text: '✓ moves focus to the month buttons first' },
                { text: '✓ keeps the picker inside the viewport' },
                { text: '9 passed · 4m 21s', muted: true },
              ],
            },
          ],
        },
      ]),
      text('Fixed the focus order; the month buttons now come before the days.'),
    ]),
    agent('r77b', 'Reviewer', 'Review, round 2 · 08:31', [
      text(
        'Round 2 is approved. The focus order note from round 1 is fixed and the browser tests pass in Safari 17 and 18.',
      ),
    ]),
    {
      kind: 'peer',
      id: 'l77',
      name: 'Lena Roy',
      meta: '08:33',
      text: 'Does this cover the picker inside the share dialog too?',
    },
    agent('r77c', 'Reviewer', 'Review, round 2 · 08:33', [
      read('t-search', 'Searched acme/web for DatePicker', '1s', [
        ['src/ui/date-picker.tsx', '3 matches'],
        ['src/share/share-dialog.tsx', '2 matches'],
        ['src/billing/invoice-filter.tsx', '1 match'],
      ]),
      text(
        'Yes. The share dialog uses the same `DatePicker` from `src/ui/date-picker.tsx`, and the Safari test opens it there as well.',
      ),
    ]),
    divider('e77', 'Run ended 08:43 · merged #1179'),
  ],
);

export const CHAT_TOOLS = run(
  '**4. Review, round 2** · started by Ada Park from Linear · 21m · $4.05 of $12',
  [
    ...H409,
    R1_NOTES,
    mine('m409t', 'Did round 2 look at the empty log case?', '09:40'),
    agent('r409t', 'Reviewer', 'Review, round 2 · 09:40', [
      {
        kind: 'tool',
        id: 't-open',
        summary: 'Read 6 files · Ran the unit tests · 14 passed',
        took: '1m 07s',
        open: true,
        groups: [SIX_FILES, unitTests('1m 04s', 14)],
      },
      text(
        'Yes. The empty log returns a file with only the header row, and `export.test.ts:22` covers it. No new notes so far.',
      ),
    ]),
  ],
);

const EXPORT_SOURCE = `export async function exportLog(req: Request) {
  const stream = db.audit.stream({ batch: 500 });
  const name = \`audit-\${today(req.workspace.timeZone)}.csv\`;
  return csvStream(stream, {
    header: AUDIT_COLUMNS,
    signal: req.signal,
    filename: name,
  });
}

export function csvStream(rows, opts) {
  opts.signal.throwIfAborted();
  // stops reading as soon as the request is cancelled`;

export const CHAT_CODE = run(
  '**4. Review, round 2** · started by Ada Park from Linear · 22m · $4.11 of $12',
  [
    mine('m409c', 'Show me how the export streams rows now.', '09:41'),
    agent('r409c', 'Reviewer', 'Review, round 2 · 09:41', [
      read('t-src', 'Read src/audit/export.ts', '1s', [['src/audit/export.ts', '84 lines']]),
      text(
        'It reads 500 rows at a time and stops when the request is cancelled, so a 2 million row log never sits in memory. From `src/audit/export.ts` on `edgar/plat-409`:',
      ),
      { kind: 'code', path: 'src/audit/export.ts · lines 12–26', code: EXPORT_SOURCE },
      text(
        'The header comes from `AUDIT_COLUMNS` in `src/audit/types.ts`, so a new column shows up in the file without touching this code.',
      ),
    ]),
    mine('m409d', 'Does it keep the old admin column order?', '09:43'),
    agent('r409d', 'Reviewer', 'Review, round 2 · 09:43', [
      text(
        'Yes: time, actor, action, target, IP. The test compares the header with the old admin export, so a change there would fail it.',
      ),
    ]),
  ],
);

export const CHAT_OFFLINE = run(
  '**4. Review, round 2** · started by Ada Park from Linear · 24m · $4.20 of $12',
  [
    ...H409,
    R1_NOTES,
    mine('m409o', 'Will the export include soft-deleted entries?', '09:45'),
    agent('r409o', 'Reviewer', 'Review, round 2 · 09:45', [
      read('t-stream', 'Read src/audit/stream.ts', '1s', [['src/audit/stream.ts', '40 lines']]),
      text(
        'No. `db.audit.stream` filters on deleted_at being empty, so soft-deleted entries stay out. If the audit team needs them, the cleanest way is a flag on the export request that',
      ),
      {
        kind: 'state',
        tone: 'offline',
        lead: 'Stopped receiving at 09:46.',
        text: 'When the connection is back, the reply carries on from this word; nothing is shown twice.',
      },
    ]),
  ],
);

export const CHAT_VIEWER = run(
  '**4. Review, round 2** · started by Ada Park from Linear · 21m · $4.05 of $12',
  [
    ...H409,
    R1_NOTES,
    agent('r409v', 'Reviewer', 'Review, round 2 · 09:40', [
      tool('t-view', 'Read 6 files · Ran the unit tests · 14 passed', '1m 07s', [
        SIX_FILES,
        unitTests('1m 04s', 14),
      ]),
      text(
        'Round 2 is reading the fixes for the two round 1 notes: the export now streams 500 rows at a time, and there is a test for an empty log.',
      ),
    ]),
    {
      kind: 'peer',
      id: 's409',
      name: 'Sam Ortiz',
      meta: '09:41',
      text: 'Keep the column order the same as the old admin export, please.',
      receipt: { kind: 'read', text: 'Read by the agent at 09:41, during Review' },
    },
    agent('r409w', 'Reviewer', 'Review, round 2 · 09:41', [
      text(
        'Kept. The columns follow the old admin export: time, actor, action, target, IP. `AUDIT_COLUMNS` lists them in that order.',
      ),
    ]),
  ],
);

export const CHAT_OUTSIDE = run(
  '**4. Review, round 2** · started by Ada Park from Linear · 19m · $3.88 of $12',
  [
    ...H409,
    R1_NOTES,
    agent('r409x', 'Reviewer', 'Review, round 2 · 09:36', [
      text('Round 2 is reading the fixes for the two round 1 notes.'),
    ]),
    {
      kind: 'peer',
      id: 'ps409',
      name: 'Priya Shah',
      meta: 'from GitHub, on pull request #1186 · 09:38',
      text: 'Can the export also include the IP address of each action? We need it for the audit next month.',
      outside: true,
    },
    agent('r409y', 'Reviewer', 'Review, round 2 · 09:38', [
      text(
        'I can answer questions here, but adding a column changes code. Someone outside the team can’t start that; an operator has to let it in first.',
      ),
      {
        kind: 'outside',
        asked: '2m ago',
        text: 'Let Priya Shah’s request into this run? The agent would add an IP address column during Review, round 2, for about $0.40.',
      },
    ]),
  ],
);

export const CHAT_EXPIRED: ChatThread = {
  kind: 'expired',
  text: 'Run R-2391 ended on Aug 28. Messages are kept for 90 days, so they were removed on Nov 26. Its cost stays in Usage and its outcome on the ticket.',
};

/** Footers. */

const compose = (placeholder: string, banner?: Banner): ThreadFooter => ({
  kind: 'compose',
  placeholder,
  banner,
});

export const FOOTER_WORKSPACE = compose(WORKSPACE_PLACEHOLDER);
export const FOOTER_STREAMING = compose('Add to this; it reaches the reply being written');
const STEER_BANNER: Banner = {
  tone: 'run',
  lead: 'PLAT-409 is in Implement.',
  text: 'A message goes into the turn running now; nothing restarts.',
};
export const FOOTER_STEER = compose(RUN_PLACEHOLDER, STEER_BANNER);
/** Steering with a # typed, so the menu opens over the run line. */
export const FOOTER_STEER_MENTION: ThreadFooter = {
  kind: 'compose',
  placeholder: RUN_PLACEHOLDER,
  banner: STEER_BANNER,
  draft: 'Compare with #',
};
export const FOOTER_STEER_WAITING = compose(RUN_PLACEHOLDER, {
  tone: 'run',
  lead: 'The agent is running the unit tests.',
  text: 'A command is never cut off; your message is read the moment it ends.',
});
export const FOOTER_REVIEW = compose(RUN_PLACEHOLDER, {
  tone: 'run',
  lead: 'PLAT-409 is in Review, round 2.',
  text: 'A message goes into the turn running now.',
});
export const FOOTER_QUESTION = compose('Or write your own answer', {
  tone: 'wait',
  lead: 'The run is waiting for your answer.',
  text: 'Pick an answer above, or write your own; 1–3 pick, Enter sends.',
});
export const FOOTER_ANSWERED = compose(RUN_PLACEHOLDER, {
  tone: 'run',
  lead: 'PLAT-418 is in Implement.',
  text: 'A message goes into the turn running now.',
});
export const FOOTER_RUN = compose(RUN_PLACEHOLDER);
export const FOOTER_MENTION: ThreadFooter = {
  kind: 'compose',
  placeholder: WORKSPACE_PLACEHOLDER,
  draft: 'Compare the cost of #PLAT-4',
};
export const FOOTER_SCREENSHOT: ThreadFooter = {
  kind: 'compose',
  placeholder: WORKSPACE_PLACEHOLDER,
  hint: false,
  caption: 'Paste or attach PNG or JPG, up to 10 MB. Images are kept with the thread.',
};
export const FOOTER_OFFLINE: ThreadFooter = {
  kind: 'compose',
  placeholder: RUN_PLACEHOLDER,
  draft: 'And include who deleted each one',
  hint: false,
  banner: {
    tone: 'offline',
    text: 'Offline. What you type is kept and sends when the connection is back.',
  },
};
export const FOOTER_LIMIT: ThreadFooter = {
  kind: 'limit',
  placeholder: 'New turns are paused until the limit resets or an Admin raises it',
  text: '**Today’s limit is reached: $150.00 of $150.** New chat and run turns wait until midnight, Berlin time. Admins can raise it.',
};
export const FOOTER_FINISHED: ThreadFooter = { kind: 'finished' };
export const FOOTER_VIEWER: ThreadFooter = {
  kind: 'viewer',
  text: '**You can read this thread, not steer the run.** Steering needs the Operator role; Sam Ortiz and Lena Roy have it, and Ada Park, an Admin, can give it.',
};
export const FOOTER_NONE: ThreadFooter = { kind: 'none' };

/** # mentions. */

export const CHAT_MENTIONS: readonly Mention[] = [
  {
    group: 'Tickets',
    id: 'PLAT-409',
    state: 'running',
    title: 'Add an audit log export',
    meta: 'Running',
  },
  {
    group: 'Tickets',
    id: 'PLAT-418',
    state: 'waiting',
    title: 'Move sessions to the new store',
    meta: 'Waiting',
  },
  {
    group: 'Tickets',
    id: 'PLAT-405',
    state: 'waiting',
    title: 'Upgrade the payments SDK',
    meta: 'Waiting',
  },
  {
    group: 'Tickets',
    id: 'PLAT-401',
    state: 'succeeded',
    title: 'Remove the old feature flags',
    meta: 'Merged',
  },
  {
    group: 'Runs',
    id: 'R-2488',
    state: 'running',
    title: 'PLAT-409 · Review, round 2',
    meta: '22m',
  },
  { group: 'Runs', id: 'R-2489', state: 'waiting', title: 'PLAT-418 · Implement', meta: '14m' },
  {
    group: 'Runs',
    id: 'checkout-service#1182',
    state: 'succeeded',
    title: 'PLAT-401 · Retry refunds when the gateway times out',
    meta: 'checkout-service',
  },
];
