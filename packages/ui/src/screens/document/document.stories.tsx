import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Toaster } from '#ui/feedback/index';
import { Rocket01Icon } from '#ui/icon/index';
import { storyNav } from '#ui/screens/fixtures/index';
import { type DocumentFrame, DocumentScreen, type DocumentScreenProps } from './document-screen';
import { DocumentSkeleton } from './skeleton';
import type {
  ScreenAction,
  ScreenBlock,
  ScreenCell,
  ScreenDocument,
  ScreenForm,
  ScreenInner,
  ScreenOption,
  ScreenRow,
  ScreenTable,
} from './types';

const text = (words: string, look: { muted?: boolean; mono?: boolean } = {}): ScreenCell => ({
  kind: 'text',
  text: words,
  ...look,
});
const link = (words: string, href: string): ScreenCell => ({ kind: 'link', text: words, href });
const time = (at: string): ScreenCell => ({ kind: 'time', at });
const DASH = text('—', { muted: true });

/** When a tag was cut, from its name: `prod/2026-11-28--16h05` is Nov 28 at 16:05 in Toronto. */
const cutAt = (tag: string) =>
  tag.replace(/^\w+\/(\d{4}-\d\d-\d\d)--(\d\d)h(\d\d)$/, '$1T$2:$3:00-05:00');

const TAGS = [
  ['prod/2026-12-01--14h20', 'Rate-limit the public search endpoint', 'canary', 5, 'a71f3d0'],
  ['prod/2026-11-28--16h05', 'Paginate the audit export', 'eu-west · us-east', 9, '4e1b9c2'],
  ['prod/2026-11-26--11h40', 'Fix the date picker in the bookings form', '', 3, '9c02e7b'],
  ['prod/2026-11-24--09h15', 'Move sessions to the new store', '', 6, '1d8a4f6'],
  ['prod/2026-11-19--14h41', 'Upgrade the payments SDK', '', 12, 'e5b7c21'],
  ['prod/2026-11-17--17h02', 'Document the retry policy', '', 2, '73c9a0e'],
  ['prod/2026-11-14--10h30', 'Split the monolith config loader', '', 6, 'b2f4d18'],
  ['prod/2026-11-12--09h05', 'Remove the unused billing exports', '', 1, '0a6e3c9'],
  ['prod/2026-11-10--15h48', 'Dark mode for the invoice view', '', 4, 'c8d1f57'],
  ['prod/2026-11-07--13h12', 'Retry failed deploy hooks', '', 3, '5f2b9e4'],
] as const;

const releaseHref = (tag: string) => `?view=release&tag=${encodeURIComponent(tag)}`;

const tagRow = ([tag, first, fleets, changes, commit]: (typeof TAGS)[number], index: number) => {
  const before = TAGS[index + 1]?.[0];
  return {
    cells: [
      text(tag, { mono: true }),
      text(first),
      fleets === '' ? DASH : { kind: 'status', text: fleets, tone: index === 0 ? 'run' : 'ok' },
      text(String(changes)),
      time(cutAt(tag)),
    ],
    href: releaseHref(tag),
    footer: [
      text(commit, { mono: true }),
      text(`${changes} pull requests`),
      ...(before === undefined ? [] : [link(`Compare with ${before}`, releaseHref(before))]),
    ],
  } satisfies ScreenRow;
};

const TAG_OPTIONS: readonly ScreenOption[] = TAGS.map(([tag, , , changes]) => ({
  value: tag,
  label: tag,
  detail: `${changes} changes`,
}));

const RELEASES_TABS = (notes: boolean): ScreenBlock => ({
  kind: 'tabs',
  items: [
    { label: 'Releases', href: '?tab=releases', count: 41, selected: !notes },
    { label: 'Notes', href: '?tab=notes', count: 18, selected: notes },
  ],
});

const PROJECT = {
  name: 'project',
  label: 'Project',
  value: 'web-api',
  options: [
    { value: 'web-api', label: 'web-api' },
    { value: 'payments', label: 'payments' },
  ],
};

const DATE = {
  name: 'date',
  label: 'Date',
  value: '90d',
  options: [
    { value: '7d', label: 'Last 7 days' },
    { value: '30d', label: 'Last 30 days' },
    { value: '90d', label: 'Last 90 days' },
  ],
};

const releasesToolbar = (search: string, fleet: string | undefined): ScreenBlock => ({
  kind: 'toolbar',
  search: { name: 'q', value: search, placeholder: 'Search releases' },
  filters: [
    PROJECT,
    {
      name: 'environment',
      label: 'Environment',
      value: 'production',
      options: [
        { value: 'production', label: 'Production' },
        { value: 'staging', label: 'Staging' },
      ],
    },
    {
      name: 'fleet',
      label: 'Fleet',
      value: fleet,
      options: ['canary', 'eu-west', 'us-east'].map((name) => ({ value: name, label: name })),
    },
    DATE,
  ],
  clear: '?tab=releases',
});

const releasesTable = (rows: readonly ScreenRow[]): ScreenTable => ({
  kind: 'table',
  columns: [
    { label: 'Tag', width: 212 },
    { label: 'First change' },
    { label: 'Fleets now', width: 150 },
    { label: 'Changes', width: 64, align: 'end' },
    { label: 'Deployed', width: 104 },
  ],
  rows,
  pager: { page: 1, size: 10, total: 41, noun: 'releases' },
  empty: {
    kind: 'state',
    figure: 'sieve',
    title: 'No releases match',
    text: 'No production tag on canary has a change that matches “invoice”.',
    action: { kind: 'link', label: 'Clear filters', href: '?tab=releases' },
  },
});

const MAIN: ScreenDocument = {
  title: 'Releases',
  meta: 'Last deploy today at 14:20',
  blocks: [RELEASES_TABS(false), releasesToolbar('', undefined), releasesTable(TAGS.map(tagRow))],
};

const MODELS: readonly ScreenOption[] = [
  { value: 'fable', label: 'Fable', detail: 'The workspace default. Paid by the workspace key.' },
  { value: 'opus', label: 'Opus', detail: 'Paid by the workspace key.' },
  { value: 'sonnet', label: 'Sonnet', detail: 'Paid by your own key.' },
  {
    value: 'openai',
    label: 'An OpenAI model',
    disabled: 'Cannot write here: this workspace has no OpenAI key.',
  },
];

const WRITE_FORM: ScreenForm = {
  title: 'Write release notes',
  path: '/notes',
  input: { project: 'web-api' },
  fields: [
    { kind: 'select', name: 'from', label: 'From', value: TAGS[1][0], options: TAG_OPTIONS },
    {
      kind: 'select',
      name: 'to',
      label: 'To',
      value: 'latest',
      options: [{ value: 'latest', label: 'Latest' }, ...TAG_OPTIONS.slice(0, 1)],
    },
    { kind: 'select', name: 'model', label: 'Model', value: 'fable', options: MODELS },
    {
      kind: 'text',
      name: 'guidelines',
      label: 'Additional guidelines (optional)',
      value: '',
      placeholder: 'Anything that matters more than the project’s guidelines. These override them.',
    },
  ],
  submit: 'Write notes',
  notice:
    'Reads the 23 cards finished since that tag and the commits of 4 repositories (at most 2,000 each), then writes the full notes and a summary.',
};

const WRITE: ScreenAction = {
  kind: 'form',
  label: 'Write notes',
  form: WRITE_FORM,
  tone: 'primary',
};

const NOTES_ROWS = [
  [
    'Nov 28 16:05 → Latest',
    'Ada Park',
    'Fable',
    ['Writing', 'run'],
    'reading cards, 12 of 23',
    '2026-12-01T14:31:00-05:00',
    '6 min',
    '$1.20',
  ],
  [
    'Nov 26 11:40 → Nov 28 16:05',
    'Ada Park',
    'Fable',
    ['Done', 'ok'],
    'edited, public, posted',
    '2026-11-28T16:09:00-05:00',
    '18 min',
    '$3.40',
  ],
  [
    'Nov 26 11:40 → Nov 28 16:05',
    'Theo Grant',
    'Opus',
    ['Done', 'ok'],
    '',
    '2026-11-28T16:02:00-05:00',
    '22 min',
    '$4.85',
  ],
  [
    'Nov 24 09:15 → Nov 26 11:40',
    'Mei Chen',
    'Fable',
    ['Done', 'ok'],
    'public',
    '2026-11-26T12:10:00-05:00',
    '14 min',
    '$2.10',
  ],
  [
    'Nov 19 14:41 → Nov 24 09:15',
    'Ada Park',
    'Opus',
    ['Failed', 'bad'],
    'stopped at 90 min',
    '2026-11-24T10:02:00-05:00',
    '1 h 30 min',
    '$6.02',
  ],
  [
    'Nov 19 14:41 → Nov 24 09:15',
    'Ada Park',
    'Fable',
    ['Done', 'ok'],
    'edited, posted',
    '2026-11-24T11:48:00-05:00',
    '26 min',
    '$3.95',
  ],
  [
    'Nov 17 17:02 → Nov 19 14:41',
    'Dev Patel',
    'Sonnet',
    ['Done', 'ok'],
    '',
    '2026-11-19T15:20:00-05:00',
    '9 min',
    '$0.88',
  ],
  [
    'Nov 12 09:05 → Nov 17 17:02',
    'Ada Park',
    'Fable',
    ['Done', 'ok'],
    'public',
    '2026-11-17T17:40:00-05:00',
    '17 min',
    '$2.64',
  ],
  [
    'Nov 10 15:48 → Nov 12 09:05',
    'Lena Roy',
    'Fable',
    ['Done', 'ok'],
    'summary rewritten',
    '2026-11-12T09:50:00-05:00',
    '12 min',
    '$1.71',
  ],
  [
    'Nov 5 10:02 → Nov 10 15:48',
    'Ada Park',
    'Opus',
    ['Done', 'ok'],
    'posted',
    '2026-11-10T16:31:00-05:00',
    '24 min',
    '$4.10',
  ],
] as const;

const notesTable = (rows: readonly ScreenRow[]): ScreenTable => ({
  kind: 'table',
  columns: [
    { label: 'Range', width: 224 },
    { label: 'Asked by', width: 96 },
    { label: 'Model', width: 64 },
    { label: 'State', width: 64 },
    { label: 'Note' },
    { label: 'Started', width: 104 },
    { label: 'Took', width: 84, align: 'end' },
    { label: 'Cost', width: 56, align: 'end' },
  ],
  rows,
  pager: { page: 1, size: 10, total: 18, noun: 'drafts' },
  empty: {
    kind: 'state',
    figure: 'sieve',
    title: 'No notes match',
    text: 'Clear the filters to see every draft.',
  },
});

const NOTES_LIST: ScreenDocument = {
  title: 'Releases',
  actions: [WRITE],
  blocks: [
    RELEASES_TABS(true),
    {
      kind: 'toolbar',
      search: { name: 'q', value: '', placeholder: 'Search notes' },
      filters: [
        PROJECT,
        { name: 'by', label: 'Asked by', options: [{ value: 'ada', label: 'Ada Park' }] },
        { name: 'model', label: 'Model', options: MODELS.slice(0, 3) },
        { name: 'state', label: 'State', options: [{ value: 'done', label: 'Done' }] },
        DATE,
      ],
      clear: '?tab=notes',
    },
    notesTable(
      NOTES_ROWS.map(([range, by, model, [state, tone], note, started, took, cost], index) => ({
        cells: [
          text(range),
          text(by),
          text(model),
          { kind: 'status', text: state, tone },
          text(note, { muted: true }),
          time(started),
          text(took),
          text(cost),
        ],
        href: `?view=notes&draft=${index + 1}`,
        footer: [
          link('Open the run', '/runs/R-2482'),
          text('Paid by the workspace key'),
          text('Public link'),
        ],
      })),
    ),
  ],
};

const SUMMARY = `- *Audit exports:* exports of any size now finish, ten thousand rows at a time.
- *Webhooks:* a failed webhook is tried five more times before it is parked. _What it enables:_ integrations that survive a short outage on their own.
- *Search limits:* the public search endpoint takes 60 requests a minute per key.
- *Payments:* every payment call needs an idempotency key. *Update your callers before you upgrade.*
- *Config:* each service reads only its own config file. *Move shared keys first.*
- *For app developers:* the retry policy has one page for webhooks, jobs and deploy hooks.
- *Security updates:* sign-in pauses after too many failed attempts.
- *Bug fixes*`;

const WRITTEN = SUMMARY.replace(' *Update your callers before you upgrade.*', '').replace(
  '- *For app developers:* the retry policy has one page for webhooks, jobs and deploy hooks.\n',
  '',
);

const FULL = `## Payments
- **Idempotency keys:** every payments call sends a key; the old call without one is removed (PLAT-405, #409).

## Exports
- **Audit export:** paged by ten thousand rows, so exports of any size finish (API-25, #398).

## Webhooks
- **Retries:** five retries with backoff, then the webhook is parked and shown in the log (API-27, #410).

## Bug fixes
- The bookings date picker no longer offers past dates (WEB-13).
- Invoices follow the workspace theme (WEB-11).
- Sign-in pauses after too many failed attempts (API-33).
- Exports keep the workspace's time zone (API-29).`;

const SLACK: ScreenAction = {
  kind: 'form',
  label: 'Post to Slack',
  tone: 'plain',
  form: {
    title: 'Post to Slack',
    path: '/notes/4f9c/slack',
    input: { draft: '4f9c' },
    fields: [
      {
        kind: 'select',
        name: 'channel',
        label: 'Channel',
        value: 'release-notes',
        options: [{ value: 'release-notes', label: '#release-notes' }],
      },
      { kind: 'text', name: 'first', label: 'First line', value: 'Deployed!' },
      { kind: 'switch', name: 'attach', label: 'Attach the full notes as a file', value: true },
    ],
    submit: 'Post',
    notice:
      'The summary goes in the message, in the channel’s usual order: features, For app developers, Security updates, then Bug fixes. A post cannot be taken back from here.',
  },
};

const NOTES_ACTIONS: readonly ScreenAction[] = [
  { kind: 'copy', label: 'Copy', text: SUMMARY, icon: 'Copy01Icon' },
  {
    kind: 'download',
    label: 'Download',
    filename: 'release-notes.md',
    text: FULL,
    icon: 'Download04Icon',
  },
  { kind: 'link', label: 'Edit', href: '?mode=edit', icon: 'PencilEdit02Icon' },
  SLACK,
  {
    kind: 'call',
    label: 'Rewrite the summary',
    path: '/notes/4f9c/rewrite',
    input: { draft: '4f9c' },
    confirm: {
      title: 'Rewrite the summary?',
      text: 'This replaces the summary, and the edits Ada Park made to it 2 hours ago.',
      confirm: 'Rewrite',
      danger: false,
    },
    done: 'Rewriting the summary',
  },
  {
    kind: 'call',
    label: 'Delete',
    path: '/notes/4f9c/delete',
    input: { draft: '4f9c' },
    tone: 'danger',
    confirm: {
      title: 'Delete these notes?',
      text: 'Nobody can read them again, and their public link stops working.',
      confirm: 'Delete',
      danger: true,
    },
    done: 'Notes deleted',
  },
];

const rail = (state: ScreenCell, extra: boolean) => [
  {
    rows: [
      { label: 'State', value: state },
      { label: 'Asked by', value: text('Ada Park, Nov 28 at 16:09') },
      { label: 'Model', value: text('Fable · paid by the workspace key') },
      { label: 'Took', value: text('18 min · $3.40') },
      { label: 'Run', value: link('Open the run', '/runs/R-2482') },
      {
        label: 'Guidelines',
        value: text('Lead with the payments change; app developers read these first.'),
      },
      { label: 'Read', value: text('9 changes · 23 cards · 4 repositories · 61 commits') },
    ],
  },
  ...(extra
    ? [
        {
          rows: [
            {
              label: 'Public link',
              value: link(
                'edgar.example.com/pub/notes/4f9c',
                'https://edgar.example.com/pub/notes/4f9c',
              ),
            },
          ],
          actions: [
            { kind: 'copy', label: 'Copy link', text: 'https://edgar.example.com/pub/notes/4f9c' },
            {
              kind: 'call',
              label: 'Stop sharing',
              path: '/notes/4f9c/unshare',
              input: { draft: '4f9c' },
              confirm: {
                title: 'Stop sharing these notes?',
                text: 'The link stops working for everyone who has it.',
                confirm: 'Stop sharing',
                danger: true,
              },
              done: 'Sharing stopped',
            },
          ] satisfies readonly ScreenAction[],
        },
        {
          rows: [
            {
              label: 'Slack',
              value: text('Posted to #release-notes on Nov 28 at 16:20, full notes attached'),
            },
          ],
        },
      ]
    : []),
];

const DONE = { kind: 'status', text: 'Done', tone: 'ok' } as const satisfies ScreenCell;

const notesPage = (
  main: readonly ScreenInner[],
  over: Partial<ScreenDocument> = {},
  state: ScreenCell = DONE,
): ScreenDocument => ({
  title: 'Release notes',
  meta: 'web-api, from Nov 26 at 11:40 to Nov 28 at 16:05: 9 changes and 23 cards.',
  back: { label: 'Notes', href: '?tab=notes' },
  actions: NOTES_ACTIONS,
  blocks: [{ kind: 'split', main, rail: rail(state, state === DONE) }],
  ...over,
});

const NOTES_MARKDOWN: ScreenInner = {
  kind: 'markdown',
  sets: [
    { label: 'Summary', text: SUMMARY },
    { label: 'Full notes', text: FULL },
  ],
  caption: 'Summary edited by Ada Park, 2 hours ago.',
  actions: [{ kind: 'link', label: 'Compare with what was written', href: '?mode=compare' }],
};

const NOTES = notesPage([NOTES_MARKDOWN]);

const DONE_TAG: ScreenCell = { kind: 'status', text: 'On this tag', tone: 'ok' };

const DETAIL: ScreenDocument = {
  title: 'prod/2026-11-28--16h05',
  meta: 'Paginate the audit export and 8 more changes, deployed to production on Nov 28 at 16:05.',
  back: { label: 'Releases', href: '?tab=releases' },
  actions: [
    {
      kind: 'copy',
      label: 'Copy link',
      text: 'https://edgar.example.com/releases?tag=prod/2026-11-28--16h05',
      icon: 'Copy01Icon',
    },
    { ...WRITE, tone: 'plain', icon: 'PencilEdit02Icon' },
  ],
  blocks: [
    {
      kind: 'split',
      main: [
        {
          kind: 'toolbar',
          filters: [
            { name: 'from', label: 'From', value: TAGS[2][0], options: TAG_OPTIONS },
            { name: 'to', label: 'To', value: TAGS[1][0], options: TAG_OPTIONS },
          ],
        },
        {
          kind: 'table',
          columns: [
            { label: 'Card', width: 92 },
            { label: 'Change' },
            { label: 'Pull request', width: 96 },
            { label: 'Merged by', width: 104 },
            { label: 'Merged', width: 112 },
          ],
          rows: [
            [
              'API-25',
              'Paginate the audit export',
              'Exports over 10,000 rows timed out.',
              '#398',
              'Chloé Martin',
              '2026-11-28T15:12:00-05:00',
            ],
            [
              'PLAT-399',
              'Split the monolith config loader',
              'Each service now loads only its own config.',
              '#401',
              'Ada Park',
              '2026-11-28T13:40:00-05:00',
            ],
            [
              'API-27',
              'Retry webhooks with backoff',
              'A failed webhook is retried five times, then parked.',
              '#410',
              'Lena Roy',
              '2026-11-28T11:02:00-05:00',
            ],
            [
              'WEB-13',
              'Fix the date picker in the bookings form',
              'Dates before today could be picked.',
              '#407',
              'Mei Chen',
              '2026-11-27T17:55:00-05:00',
            ],
            [
              'PLAT-405',
              'Move every payments caller to idempotency keys',
              'The old payments SDK call is removed.',
              '#409',
              'Ada Park',
              '2026-11-27T16:20:00-05:00',
            ],
            [
              'DOCS-8',
              'Document the retry policy',
              'One page for webhooks, jobs and deploy hooks.',
              '#405',
              'Theo Grant',
              '2026-11-27T10:31:00-05:00',
            ],
            [
              'API-31',
              'Rate-limit the public search endpoint',
              '60 requests a minute per key.',
              '#403',
              'Dev Patel',
              '2026-11-26T18:47:00-05:00',
            ],
            [
              'WEB-11',
              'Dark mode for the invoice view',
              'Invoices follow the workspace theme.',
              '#402',
              'Lena Roy',
              '2026-11-26T15:09:00-05:00',
            ],
            [
              'PLAT-420',
              'Remove the unused billing exports',
              'Three exports nobody called since August.',
              '#412',
              'Sam Ortiz',
              '2026-11-26T12:44:00-05:00',
            ],
          ].map(([card = '', change = '', detail = '', pull = '', by = '', at = '']) => ({
            cells: [
              link(card, `https://linear.example.com/acme/issue/${card}`),
              {
                kind: 'text',
                text: change,
                detail,
                ...(card === 'PLAT-399' ? { tags: [{ text: 'Migration', tone: 'wait' }] } : {}),
                ...(card === 'PLAT-405' ? { tags: [{ text: 'Breaking', tone: 'bad' }] } : {}),
              },
              link(pull, `https://github.com/acme/web-api/pull/${pull.slice(1)}`),
              text(by),
              time(at),
            ],
          })),
          pager: { page: 1, size: 10, total: 9, noun: 'changes' },
          empty: {
            kind: 'state',
            figure: 'drawer',
            title: 'No changes in this range',
            text: 'Pick an older From tag.',
          },
        },
      ],
      rail: [
        {
          rows: [
            { label: 'Environment', value: text('Production') },
            { label: 'Deployed', value: time('2026-11-28T16:05:00-05:00') },
            { label: 'Commit', value: text('4e1b9c2', { mono: true }) },
          ],
        },
        {
          title: 'Fleets now',
          rows: [
            { label: 'eu-west', value: DONE_TAG },
            { label: 'us-east', value: DONE_TAG },
            { label: 'canary', value: { kind: 'status', text: 'Ahead', tone: 'run' } },
          ],
        },
        {
          rows: [
            { label: 'Before', value: link(TAGS[2][0], releaseHref(TAGS[2][0])) },
            { label: 'After', value: link(TAGS[0][0], releaseHref(TAGS[0][0])) },
            { label: 'Notes for this range', value: text('2 drafts · newest Nov 28 16:09') },
          ],
        },
      ],
    },
  ],
};

const WRITING = notesPage(
  [
    { kind: 'notice', text: 'Writing the summary from the full notes · 4 min', tone: 'run' },
    { kind: 'markdown', sets: [{ label: 'Full notes', text: FULL }], clamp: 12 },
  ],
  {
    actions: [
      { kind: 'copy', label: 'Copy', text: FULL, icon: 'Copy01Icon' },
      {
        kind: 'call',
        label: 'Stop',
        path: '/notes/4f9c/stop',
        input: { draft: '4f9c' },
        tone: 'plain',
        confirm: {
          title: 'Stop writing these notes?',
          text: 'The run stops now and keeps nothing it wrote. Its cost so far stays in Usage.',
          confirm: 'Stop',
          danger: true,
        },
        done: 'Stopped',
      },
    ],
  },
  { kind: 'status', text: 'Writing', tone: 'run' },
);

const EDITING = notesPage(
  [
    {
      kind: 'editor',
      path: '/notes/4f9c',
      input: { draft: '4f9c' },
      sets: [
        { name: 'full', label: 'Full notes', text: FULL },
        { name: 'summary', label: 'Summary', text: SUMMARY },
      ],
      cancel: '?mode=',
    },
  ],
  { actions: [] },
);

const COMPARING = notesPage([
  {
    kind: 'compare',
    before: { label: 'As written by the run', text: WRITTEN },
    after: { label: 'Now', text: SUMMARY },
  },
]);

const FAILED_DRAFT = notesPage(
  [
    {
      kind: 'state',
      figure: 'plug',
      title: 'These notes could not be written',
      text: 'The run stopped after 90 minutes, its limit, and kept nothing. Write again with a shorter range, or open the run to see where it stopped.',
      action: { kind: 'link', label: 'Open the run', href: '/runs/R-2483' },
    },
  ],
  { actions: [{ ...WRITE, label: 'Write again', tone: 'plain' }, ...NOTES_ACTIONS.slice(-1)] },
  { kind: 'status', text: 'Failed', tone: 'bad' },
);

const pageState = (
  state: Omit<Extract<ScreenBlock, { kind: 'state' }>, 'kind'>,
): ScreenDocument => ({
  title: 'Releases',
  blocks: [{ kind: 'state', ...state }],
});

const frame: DocumentFrame = {
  current: 'releases',
  extensions: [
    {
      label: 'Releases',
      items: [{ id: 'releases', label: 'Releases', href: '/x/releases', icon: Rocket01Icon }],
    },
  ],
  waitingCount: 3,
  accountName: 'Ada Park',
  nav: storyNav({ running: 12, accountDetail: 'Admin' }),
};

const meta = {
  title: 'Screens/Document',
  component: DocumentScreen,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <>
        <Story />
        <Toaster />
      </>
    ),
  ],
  args: {
    frame,
    document: MAIN,
    query: 'tab=releases',
    onNavigate: fn<DocumentScreenProps['onNavigate']>(),
    onCall: fn<DocumentScreenProps['onCall']>(async () => ({ ok: true })),
  },
} satisfies Meta<typeof DocumentScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

/** A phone's window, as Integrations draws it. */
const PHONE = {
  layout: 'fullscreen',
  viewport: {
    options: {
      phone: { name: 'Phone, 390', styles: { width: '390px', height: '844px' }, type: 'mobile' },
    },
  },
};

const page = (canvasElement: HTMLElement) => within(canvasElement.ownerDocument.body);

/** Tags as house rows; a row's footer folds open under it, and a page link merges into the query. */
export const Main: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole('button', { name: 'Show more about prod/2026-11-28--16h05' }),
    );
    await expect(canvas.getByText('9 pull requests')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Page 2' }));
    await expect(args.onNavigate).toHaveBeenCalledWith('?tab=releases&page=2');
  },
};

export const Detail: Story = { args: { document: DETAIL, query: 'view=release' } };

/** The From tag picked from the range's filter. */
export const Range: Story = {
  args: { document: DETAIL, query: 'view=release' },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: /^From/ }));
  },
};

export const NotesList: Story = { args: { document: NOTES_LIST, query: 'tab=notes' } };

export const NotesRowOpensLine: Story = {
  name: 'Notes, a click on a row opens its line; Open and Enter open the notes',
  args: { document: NOTES_LIST, query: 'tab=notes' },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const [title] = [...canvasElement.querySelectorAll<HTMLButtonElement>('[data-row-target]')];
    if (title === undefined) throw new Error('a row expected');
    await userEvent.click(title);
    await expect(args.onNavigate).not.toHaveBeenCalled();
    await expect(canvas.getByRole('link', { name: 'Open the run' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Open' }));
    await expect(args.onNavigate).toHaveBeenLastCalledWith(expect.stringContaining('draft=1'));
    title.focus();
    await userEvent.keyboard('{Enter}');
    await expect(args.onNavigate).toHaveBeenCalledTimes(2);
    await expect(canvas.getByRole('link', { name: 'Open the run' })).toBeVisible();
  },
};

export const WriteNotes: Story = {
  args: { document: NOTES_LIST, query: 'tab=notes' },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Write notes' }));
    const dialog = await page(canvasElement).findByRole('dialog');
    await waitFor(() => expect(dialog).toBeVisible());
  },
};

export const WriteModel: Story = {
  args: { document: NOTES_LIST, query: 'tab=notes' },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Write notes' }));
    await userEvent.click(await page(canvasElement).findByRole('combobox', { name: 'Model' }));
  },
};

export const NotesEmpty: Story = {
  args: {
    query: 'tab=notes',
    document: {
      title: 'Releases',
      actions: [WRITE],
      blocks: [
        RELEASES_TABS(true),
        {
          kind: 'state',
          figure: 'basket',
          title: 'No notes yet',
          text: 'Notes are written from a range of tags. Pick a release and write its notes.',
          action: { ...WRITE, tone: 'plain' },
        },
      ],
    },
  },
};

export const Notes: Story = { args: { document: NOTES, query: 'view=notes&draft=2' } };

/** Notes longer than the window: only the text scrolls, under the title and the tabs, above the buttons and beside the rail. */
export const NotesTextScrolls: Story = {
  name: 'Notes, only the text scrolls',
  parameters: {
    layout: 'fullscreen',
    viewport: {
      options: {
        laptop: {
          name: 'Laptop, 1280',
          styles: { width: '1280px', height: '720px' },
          type: 'desktop',
        },
      },
    },
  },
  globals: { viewport: { value: 'laptop' } },
  args: {
    document: notesPage([
      {
        ...NOTES_MARKDOWN,
        caption: undefined,
        sets: [
          {
            label: 'Summary',
            text: Array.from({ length: 80 }, (_, at) => `- Change ${at + 1} of the notes.`).join(
              '\n',
            ),
          },
          { label: 'Full notes', text: FULL },
        ],
      },
    ]),
    query: 'view=notes&draft=2',
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const still = [
      canvas.getByRole('heading', { name: 'Release notes', level: 2 }),
      canvas.getByRole('tablist', { name: 'Texts' }),
      canvas.getByText('Compare with what was written'),
      canvas.getByRole('complementary', { name: 'Details' }),
    ];
    const before = still.map((part) => part.getBoundingClientRect().top);
    const late = canvas.getByText('Change 70 of the notes.');
    late.scrollIntoView({ block: 'center' });
    await waitFor(() => expect(late.getBoundingClientRect().top).toBeLessThan(window.innerHeight));
    await expect(still.map((part) => part.getBoundingClientRect().top)).toEqual(before);
  },
};

export const DraftWriting: Story = { args: { document: WRITING, query: 'view=notes&draft=1' } };

export const DraftEdit: Story = { args: { document: EDITING, query: 'view=notes&mode=edit' } };

export const DraftCompare: Story = {
  args: { document: COMPARING, query: 'view=notes&mode=compare' },
};

export const DraftFailed: Story = { args: { document: FAILED_DRAFT, query: 'view=notes&draft=5' } };

export const SlackPost: Story = {
  args: { document: NOTES, query: 'view=notes&draft=2' },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Post to Slack' }));
  },
};

/** Delete from the More menu asks first, in red. */
export const Confirms: Story = {
  args: { document: NOTES, query: 'view=notes&draft=2' },
  play: async ({ canvasElement }) => {
    const header = within(canvasElement).getAllByRole('button', { name: 'More actions' })[0];
    if (header === undefined) throw new Error('no More button');
    await userEvent.click(header);
    await userEvent.click(await page(canvasElement).findByRole('menuitem', { name: 'Delete' }));
    await expect(await page(canvasElement).findByRole('alertdialog')).toBeVisible();
  },
};

export const PublicNotes: Story = {
  args: {
    document: {
      title: 'web-api release notes',
      meta: 'From Nov 26 at 11:40 to Nov 28 at 16:05.',
      blocks: [NOTES_MARKDOWN],
    },
  },
};

export const Filtered: Story = {
  args: {
    query: 'tab=releases&q=invoice&fleet=canary',
    document: {
      ...MAIN,
      blocks: [RELEASES_TABS(false), releasesToolbar('invoice', 'canary'), releasesTable([])],
    },
  },
};

export const Empty: Story = {
  args: {
    document: pageState({
      figure: 'drawer',
      title: 'No releases of web-api yet',
      text: 'A release shows once a tag like prod/2026-11-19--14h41 is pushed and deployed.',
    }),
  },
};

export const Loading: Story = {
  render: () => <DocumentSkeleton frame={frame} title="Releases" />,
};

export const Failed: Story = {
  args: {
    document: pageState({
      figure: 'plug',
      title: 'Releases didn’t answer',
      text: 'The extension did not answer in time. Nothing is lost; try again in a moment.',
      action: { kind: 'link', label: 'Retry', href: '?tab=releases' },
    }),
  },
};

export const Denied: Story = {
  args: {
    document: pageState({
      figure: 'door',
      title: 'Releases is for Admins',
      text: 'Ask a workspace Admin to open it, or to make you an Admin.',
    }),
  },
};

export const Dark: Story = { globals: { colorScheme: 'dark' } };

export const DarkNotes: Story = {
  args: { document: NOTES, query: 'view=notes&draft=2' },
  globals: { colorScheme: 'dark' },
};

export const Phone: Story = {
  name: 'Phone, 390',
  args: { frame: { ...frame, nav: storyNav({ collapsed: true }) } },
  parameters: PHONE,
  globals: { viewport: { value: 'phone' } },
};

export const PhoneNotes: Story = {
  name: 'Phone, 390, notes',
  args: {
    frame: { ...frame, nav: storyNav({ collapsed: true }) },
    document: NOTES,
    query: 'view=notes',
  },
  parameters: PHONE,
  globals: { viewport: { value: 'phone' } },
};
