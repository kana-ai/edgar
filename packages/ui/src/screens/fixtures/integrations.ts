import type {
  AddChoice,
  AddExtension,
  ErrorsData,
  Extension,
  ExtensionDetail,
  FeederData,
  Health,
  IntegrationsData,
  RowEnd,
  SetupStep,
} from '#ui/screens/integrations/index';

const HEALTHY: Health = { kind: 'healthy' };
const MENU: RowEnd = { kind: 'menu' };
const ON: RowEnd = { kind: 'switch', on: true };

/** Every extension in edgar.config.ts, all healthy, as of 10:20. */
export const EXTENSIONS: readonly Extension[] = [
  {
    id: 'linear',
    name: 'Linear',
    sub: 'Tracker · Acme · teams PLAT, API, WEB',
    logo: 'linear',
    kind: 'tracker',
    health: HEALTHY,
    lastSignal: 'Webhook 3m ago',
    end: MENU,
  },
  {
    id: 'api',
    name: 'GitHub · acme/api',
    sub: 'Repository · EDGAR app · main is protected',
    logo: 'github',
    kind: 'repository',
    health: HEALTHY,
    lastSignal: 'Webhook 1m ago',
    end: MENU,
  },
  {
    id: 'web',
    name: 'GitHub · acme/web',
    sub: 'Repository · EDGAR app · main is protected',
    logo: 'github',
    kind: 'repository',
    health: HEALTHY,
    lastSignal: 'Webhook 6m ago',
    end: MENU,
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    sub: 'Model key · Claude Code',
    logo: 'claude',
    kind: 'modelKey',
    health: HEALTHY,
    lastSignal: 'Tested 10:02',
    end: MENU,
  },
  {
    id: 'openai',
    name: 'OpenAI',
    sub: 'Model key · Codex review',
    logo: 'openai',
    kind: 'modelKey',
    health: HEALTHY,
    lastSignal: 'Tested 10:02',
    end: MENU,
  },
  {
    id: 'slack',
    name: 'Slack',
    sub: 'Channel · #eng-agents',
    logo: 'slack',
    kind: 'channel',
    health: HEALTHY,
    lastSignal: 'Posted 12m ago',
    end: MENU,
  },
  {
    id: 'email',
    name: 'Email',
    sub: 'Channel · reminders to each member',
    logo: 'mail',
    kind: 'channel',
    health: HEALTHY,
    lastSignal: 'Sent 1h ago',
    end: MENU,
  },
  {
    id: 'sentry',
    name: 'Sentry',
    sub: 'Feeder · acme-api · adds a screen',
    logo: 'bug',
    kind: 'feeder',
    health: HEALTHY,
    lastSignal: '14 today · 3 runs',
    end: ON,
  },
  {
    id: 'inbox',
    name: 'Support inbox',
    sub: 'Feeder · outside the team · support@acme.dev',
    logo: 'inbox',
    kind: 'feeder',
    health: HEALTHY,
    lastSignal: '6 today · 1 run',
    end: ON,
  },
];

/** The list with some rows changed. */
const withRows = (changes: Readonly<Record<string, Partial<Extension>>>): readonly Extension[] =>
  EXTENSIONS.map((e) => ({ ...e, ...changes[e.id] }));

const LINEAR_PACKAGE = { label: 'Package', value: '@edgar/linear 1.4.0', mono: true };
const LINEAR_ACCOUNT = { label: 'Account', value: 'Acme, installed by Ada Park on 3 Nov' };
const GITHUB_PACKAGE = { label: 'Package', value: '@edgar/github 2.1.0', mono: true };

const LINEAR_OK: ExtensionDetail = {
  health: HEALTHY,
  properties: [
    LINEAR_PACKAGE,
    LINEAR_ACCOUNT,
    { label: 'Config', value: 'edgar.config.ts, line 9' },
  ],
  command: 'edgar doctor linear',
  checks: [
    { name: 'The app’s token works', state: 'ok', time: '120ms' },
    { name: 'Reads issues in PLAT, API and WEB', state: 'ok', time: '310ms' },
    { name: 'Comments and moves issues', state: 'ok', time: '280ms' },
    { name: 'Webhook came in the last hour', state: 'ok', time: '3m ago' },
    { name: 'The edgar label exists', state: 'ok', time: '90ms' },
  ],
  lately: [
    { text: 'Read PLAT-420 from a label', time: '09:44' },
    { text: 'Moved WEB-77 to Done', time: '08:43' },
    { text: 'Commented on PLAT-418', time: '08:31' },
  ],
};

const TOKEN_EXPIRED: Health = {
  kind: 'problem',
  tone: 'bad',
  label: 'Token expired',
  icon: 'alert',
  attention: true,
};

const LINEAR_BAD: ExtensionDetail = {
  health: TOKEN_EXPIRED,
  properties: [LINEAR_PACKAGE, LINEAR_ACCOUNT, { label: 'Since', value: 'Today 09:58' }],
  command: 'edgar doctor linear',
  checks: [
    {
      name: 'The app’s token works',
      state: 'bad',
      time: '09:58',
      output: {
        error: '401 Unauthorized from api.linear.app',
        detail: 'token expired on 27 Nov, 09:58',
      },
    },
    { name: 'Reads issues', state: 'stop', time: 'not run' },
    { name: 'Comments and moves issues', state: 'stop', time: 'not run' },
    { name: 'Webhook came in the last hour', state: 'ok', time: '6m ago' },
  ],
  notes: [
    'EDGAR can’t read new tickets or write back. New tickets wait. 2 updates are kept and sent once, after you reconnect: WEB-77 to Done, and a comment on PLAT-418.',
    'What to do: reconnect with Acme’s Linear app. A Linear admin approves it; no personal token is used.',
  ],
  actions: [
    { id: 'check', label: 'Check again', primary: false },
    { id: 'reconnect', label: 'Reconnect', primary: true },
  ],
  viewerNote: 'Only an Admin can reconnect. Admins were told in #eng-agents at 09:58.',
};

const LINEAR_CHECKING: ExtensionDetail = {
  health: { kind: 'checking' },
  properties: [
    LINEAR_PACKAGE,
    { label: 'Started', value: 'By you, 10:20:14' },
    { label: 'Last result', value: 'Healthy, 10:18' },
  ],
  command: 'edgar doctor linear',
  checks: [
    { name: 'The app’s token works', state: 'ok', time: '120ms' },
    { name: 'Reads issues in PLAT, API and WEB', state: 'ok', time: '310ms' },
    { name: 'Comments and moves issues', state: 'run', time: '' },
    { name: 'Webhook came in the last hour', state: 'queue', time: '' },
    { name: 'The edgar label exists', state: 'queue', time: '' },
  ],
  aside: 'The CLI and agents see these results the moment each check ends.',
};

const NO_WEBHOOK: Health = {
  kind: 'problem',
  tone: 'wait',
  label: 'No webhooks for 2h',
  icon: 'alert',
  attention: true,
};

const API_WEBHOOK: ExtensionDetail = {
  health: NO_WEBHOOK,
  properties: [
    GITHUB_PACKAGE,
    { label: 'Usually', value: 'About 30 an hour' },
    { label: 'Last one', value: 'Today 07:42' },
  ],
  command: 'edgar doctor github',
  checks: [
    { name: 'The app’s token works', state: 'ok', time: '140ms' },
    { name: 'Pushes branches', state: 'ok', time: '220ms' },
    { name: 'Opens pull requests', state: 'ok', time: '260ms' },
    {
      name: 'Webhook came in the last hour',
      state: 'wait',
      time: '2h 38m',
      output: { detail: 'last delivery 07:42 · none since' },
    },
  ],
  notes: [
    'Until webhooks come back, EDGAR asks GitHub every 5 minutes, so nothing is lost. Checks and reviews show up to 5 minutes late.',
    'What to do: in acme/api, open Settings, Webhooks and look at recent deliveries; a failed one says why. Then send a test ping.',
  ],
  actions: [
    { id: 'open-github', label: 'Open in GitHub', primary: false },
    { id: 'ping', label: 'Send a test ping', primary: true },
  ],
};

const MISSING_PERMISSION: Health = {
  kind: 'problem',
  tone: 'bad',
  label: 'Missing permission',
  icon: 'alert',
  attention: true,
};

const WEB_PERMISSION: ExtensionDetail = {
  health: MISSING_PERMISSION,
  properties: [
    GITHUB_PACKAGE,
    { label: 'Asked for', value: 'Today 09:20' },
    { label: 'Blocks', value: 'WEB-79, parked at Merge' },
  ],
  command: 'edgar doctor github',
  checks: [
    { name: 'The app’s token works', state: 'ok', time: '130ms' },
    { name: 'Pushes branches', state: 'ok', time: '240ms' },
    {
      name: 'Opens pull requests',
      state: 'bad',
      time: '09:20',
      output: {
        error: '403: needs pull_requests: write',
        detail: 'the app has pull_requests: read',
      },
    },
    { name: 'Webhook came in the last hour', state: 'ok', time: '6m ago' },
  ],
  notes: [
    'The EDGAR app can push to acme/web but can’t open pull requests, so runs there park at Merge.',
    'What to do: an owner of the acme organisation approves the new permission in GitHub, under Settings, GitHub Apps, EDGAR. Then check again.',
  ],
  actions: [
    { id: 'check', label: 'Check again', primary: false },
    { id: 'open-request', label: 'Open the request in GitHub', primary: true },
  ],
};

const RATE_LIMITED: Health = {
  kind: 'problem',
  tone: 'wait',
  label: 'Retries at 10:42',
  icon: 'clock',
  attention: false,
};

const API_RATE: ExtensionDetail = {
  health: { ...RATE_LIMITED, label: 'Rate limited' },
  properties: [
    GITHUB_PACKAGE,
    { label: 'Limit', value: '5,000 calls an hour, for the app' },
    { label: 'Retries', value: '10:42, in 6 minutes' },
  ],
  command: 'edgar doctor github',
  checks: [
    { name: 'The app’s token works', state: 'ok', time: '140ms' },
    {
      name: 'Calls left this hour',
      state: 'wait',
      time: '0 of 5,000',
      output: { detail: 'used up at 10:36 · resets 10:42' },
    },
    { name: 'Webhook came in the last hour', state: 'ok', time: '1m ago' },
  ],
  notes: [
    'Calls to GitHub wait and go out in order at 10:42. Nothing is dropped and nothing is sent twice. Running work waits at its next GitHub step.',
    'What to do: nothing now. Most calls today were checks polling, 3,900 of them; if this happens often, send check results by webhook instead.',
  ],
};

const CHECKED = 'Same checks as `edgar doctor` · checked 2m ago';
const ATTENTION = '1 needs attention · checked 1m ago';

export const INTEGRATIONS: IntegrationsData = {
  extensions: EXTENSIONS,
  meta: CHECKED,
  details: { linear: LINEAR_OK },
};

export const INTEGRATIONS_TOKEN_EXPIRED: IntegrationsData = {
  extensions: withRows({
    linear: {
      health: TOKEN_EXPIRED,
      lastSignal: 'Failing since 09:58',
      end: { kind: 'fix', id: 'reconnect', label: 'Reconnect', primary: true },
    },
  }),
  meta: ATTENTION,
  details: { linear: LINEAR_BAD },
};

export const INTEGRATIONS_CHECKING: IntegrationsData = {
  extensions: EXTENSIONS.map((e) =>
    e.kind === 'modelKey'
      ? { ...e, lastSignal: 'Checked 10:20' }
      : { ...e, health: { kind: 'checking' } },
  ),
  meta: 'Checking · 2 of 9 done',
  checking: true,
  details: { linear: LINEAR_CHECKING },
};

export const INTEGRATIONS_NO_WEBHOOK: IntegrationsData = {
  extensions: withRows({
    api: {
      health: NO_WEBHOOK,
      lastSignal: 'Last webhook 07:42',
      end: { kind: 'fix', id: 'ping', label: 'Send a test ping', primary: false },
    },
  }),
  meta: ATTENTION,
  details: { api: API_WEBHOOK },
};

export const INTEGRATIONS_MISSING_PERMISSION: IntegrationsData = {
  extensions: withRows({
    web: {
      health: MISSING_PERMISSION,
      lastSignal: 'Since 09:20',
      end: { kind: 'fix', id: 'open-github', label: 'Open in GitHub', primary: false },
    },
  }),
  meta: ATTENTION,
  details: { web: WEB_PERMISSION },
};

export const INTEGRATIONS_RATE_LIMITED: IntegrationsData = {
  extensions: withRows({
    api: { health: RATE_LIMITED, end: { kind: 'none' } },
    web: { health: RATE_LIMITED, end: { kind: 'none' } },
  }),
  meta: 'Rate limited by GitHub until 10:42',
  details: { api: API_RATE },
};

/** The same list, Theo Grant reading it: Linear's token has expired. */
export const INTEGRATIONS_VIEWER: IntegrationsData = {
  extensions: withRows({ linear: { health: TOKEN_EXPIRED, lastSignal: 'Failing since 09:58' } }),
  meta: ATTENTION,
  details: { linear: LINEAR_BAD },
};

export const INTEGRATIONS_NONE: IntegrationsData = { extensions: [], meta: '', details: {} };

/** Before Sentry is added. */
export const INTEGRATIONS_WITHOUT_SENTRY: IntegrationsData = {
  extensions: EXTENSIONS.filter((e) => e.id !== 'sentry'),
  meta: CHECKED,
  details: {},
};

export const SETUP_STEPS: readonly SetupStep[] = [
  {
    id: 'linear',
    title: 'Connect the tracker',
    help: 'Linear: EDGAR reads tickets and writes back',
    cli: 'edgar add linear',
    action: 'Connect Linear',
    primary: true,
  },
  {
    id: 'github',
    title: 'Add a repository',
    help: 'Installs the EDGAR GitHub app on one repository',
    cli: 'edgar add github --repo acme/api',
    action: 'Add GitHub',
    primary: false,
  },
  {
    id: 'key',
    title: 'Set a model key',
    help: 'Kept by the deployment, never shown again',
    cli: 'edgar secrets set ANTHROPIC_API_KEY',
    action: 'Set key',
    primary: false,
  },
  {
    id: 'slack',
    title: 'Pick a Slack channel',
    optional: true,
    help: 'Where reminders go; email works without it',
    cli: 'edgar add slack --channel "#eng-agents"',
    action: 'Add Slack',
    primary: false,
  },
];

const GITHUB_CHOICE: AddChoice = {
  id: 'github',
  package: '@edgar/extension-github 1.4.0',
  importLine: "import { github } from '@edgar/extension-github';",
  call: 'github()',
  optionsRequired: true,
  diff: {
    added: 2,
    lines: [
      { kind: 'context', number: 2, text: "import { defineConfig } from '@edgar/core';" },
      { kind: 'add', number: 3, text: "import { github } from '@edgar/extension-github';" },
      { kind: 'context', number: 4, text: "import { linear } from '@edgar/extension-linear';" },
      { kind: 'context', number: 8, text: "    linear({ teams: ['PLAT'] })," },
      { kind: 'add', number: 9, text: '    github(),' },
      { kind: 'context', number: 10, text: '  ],' },
    ],
  },
  variables: [{ name: 'GITHUB_TOKEN' }],
  hosts: ['api.github.com'],
};

const SLACK_CHOICE: AddChoice = {
  id: 'slack',
  package: '@edgar/extension-slack 0.8.0',
  importLine: "import { slack } from '@edgar/extension-slack';",
  call: 'slack()',
  optionsRequired: false,
  variables: [
    { name: 'SLACK_BOT_TOKEN', set: false },
    { name: 'SLACK_APP_TOKEN', set: true },
  ],
  hosts: ['slack.com'],
};

/** Add an extension, nothing picked yet. */
export const ADD_PICK: AddExtension = { choices: [GITHUB_CHOICE, SLACK_CHOICE] };

/** GitHub picked, with the change against the workspace's edgar.config.ts. */
export const ADD_GITHUB: AddExtension = { ...ADD_PICK, picked: GITHUB_CHOICE };

/** GitHub picked when the page cannot read edgar.config.ts: the two lines alone. */
export const ADD_GITHUB_NO_FILE: AddExtension = {
  ...ADD_PICK,
  picked: { ...GITHUB_CHOICE, diff: undefined },
};

/** Every built-in extension is mounted. */
export const ADD_NOTHING_LEFT: AddExtension = { choices: [] };

/** After Check: GitHub is mounted now, with its doctor lines. */
export const ADD_GITHUB_MOUNTED: AddExtension = {
  choices: [SLACK_CHOICE],
  picked: GITHUB_CHOICE,
  check: {
    kind: 'mounted',
    checks: [
      { name: 'github is mounted', state: 'ok' },
      {
        name: 'GITHUB_TOKEN is not set',
        state: 'bad',
        output: { error: 'Set GITHUB_TOKEN in the server environment and restart edgard.' },
      },
    ],
  },
};

/** After Check: GitHub is still not mounted. */
export const ADD_GITHUB_MISSING: AddExtension = { ...ADD_GITHUB, check: { kind: 'missing' } };

const STARTED = { kind: 'run', label: 'Started a run' } as const;
const MERGED = { kind: 'merged', label: 'Merged into a ticket' } as const;

const FEED = [
  {
    id: 'ACME-API-3F1',
    cameIn: '10:21',
    title: 'TypeError: cannot read “id” of undefined',
    sub: 'ACME-API-3F1 · 212 events · 38 users',
    triage: STARTED,
    result: 'PLAT-421 · R-2492',
  },
  {
    id: 'ACME-API-3E7',
    cameIn: '10:05',
    title: 'Timeout calling the billing queue',
    sub: 'ACME-API-3E7 · 48 events',
    triage: MERGED,
    result: 'API-29',
  },
  {
    id: 'ACME-API-3F0',
    cameIn: '09:58',
    title: 'TypeError: cannot read “id” of undefined',
    sub: 'ACME-API-3F0 · 9 events',
    triage: { kind: 'ignored', label: 'Ignored, duplicate' },
    result: 'Same as ACME-API-3F1',
  },
  {
    id: 'ACME-API-3D2',
    cameIn: '09:40',
    title: 'Rate limit exceeded on /v1/export',
    sub: 'ACME-API-3D2 · 1,204 events',
    triage: { kind: 'asked', label: 'Asked a question' },
    result: 'In #eng-agents, 40m',
  },
  {
    id: 'ACME-API-3C8',
    cameIn: '09:12',
    title: 'ResizeObserver loop limit exceeded',
    sub: 'ACME-API-3C8 · 30 events',
    triage: { kind: 'ignored', label: 'Ignored' },
    result: 'Browser noise',
  },
  {
    id: 'ACME-API-3C1',
    cameIn: '08:55',
    title: 'Null value in the invoice PDF render',
    sub: 'ACME-API-3C1 · 17 events · 4 users',
    triage: STARTED,
    result: 'API-34 · R-2489',
  },
  {
    id: 'ACME-API-3B9',
    cameIn: '08:31',
    title: 'Payment webhook signature mismatch',
    sub: 'ACME-API-3B9 · 6 events',
    triage: MERGED,
    result: 'PLAT-405',
  },
] as const satisfies FeederData['items'];

const HELD = { kind: 'held', label: 'Held, paused' } as const;
const WAITS = 'Waits for Resume';

const SENTRY_META = '`@edgar/sentry 0.9.2` · project acme-api · added by Ada Park on 18 Nov';
const SENTRY_FOOTNOTE =
  'Triage decides each item, for Sentry. An operator can change any decision from the item.';

export const SENTRY_FEEDER: FeederData = {
  id: 'sentry',
  name: 'Sentry',
  meta: SENTRY_META,
  title: 'Errors from Sentry',
  tiles: [
    { label: 'Came in today', value: '14' },
    { label: 'Started a run', value: '3' },
    { label: 'Merged', value: '4' },
    { label: 'Ignored', value: '6' },
    { label: 'Asked', value: '1' },
  ],
  items: FEED,
  footnote: SENTRY_FOOTNOTE,
  details: {
    'ACME-API-3F1': {
      sub: 'ACME-API-3F1 · came in 10:21',
      properties: [
        { label: 'Events', value: '212 in the last hour' },
        { label: 'Users', value: '38' },
        { label: 'First seen', value: 'With release api@4.2.0' },
        { label: 'Ticket', value: 'PLAT-421, opened by triage' },
        { label: 'Run', value: 'R-2492 · Plan' },
      ],
      why: 'No open ticket matched this error. It started with release 4.2.0 and hits sign-in for 38 users, so triage opened PLAT-421 and started a run.',
      alsoMatched: [{ text: 'ACME-API-3F0, ignored as a duplicate', time: '09:58' }],
    },
  },
};

export const SENTRY_FEEDER_PAUSED: FeederData = {
  ...SENTRY_FEEDER,
  tiles: [
    { label: 'Came in today', value: '18' },
    { label: 'Started a run', value: '3' },
    { label: 'Merged', value: '4' },
    { label: 'Ignored', value: '6' },
    { label: 'Waiting', value: '4' },
  ],
  items: [
    {
      id: 'ACME-API-3F9',
      cameIn: '10:44',
      title: 'Slow query on /v1/reports',
      sub: 'ACME-API-3F9 · 22 events',
      triage: HELD,
      result: WAITS,
    },
    {
      id: 'ACME-API-3F1-more',
      cameIn: '10:39',
      title: 'TypeError in sessions/store.ts',
      sub: 'ACME-API-3F1 · 31 more events',
      triage: HELD,
      result: WAITS,
    },
    {
      id: 'ACME-API-3F6',
      cameIn: '10:31',
      title: 'Redis connection reset',
      sub: 'ACME-API-3F6 · 8 events',
      triage: HELD,
      result: WAITS,
    },
    {
      id: 'ACME-API-3F4',
      cameIn: '10:26',
      title: 'Unhandled rejection in the export job',
      sub: 'ACME-API-3F4 · 3 events',
      triage: HELD,
      result: WAITS,
    },
    ...FEED.slice(0, 3),
  ],
  paused:
    'Paused by Ada Park at 10:22, “load test on staging until 11:00”. New items are kept but not triaged: 4 waiting. On Resume, triage takes them oldest first. Nothing is dropped.',
};

export const SENTRY_ERRORS: ErrorsData = {
  meta: 'From the Sentry extension · acme-api · last 24 hours',
  rows: [
    {
      id: 'ACME-API-3F1',
      title: 'TypeError: cannot read “id” of undefined',
      file: 'sessions/store.ts',
      events: 252,
      users: 38,
      lastSeen: '1m ago',
      triage: { kind: 'run', label: 'Run R-2492' },
    },
    {
      id: 'ACME-API-3D2',
      title: 'Rate limit exceeded on /v1/export',
      file: 'api/export.ts',
      events: 1204,
      users: 2,
      lastSeen: '4m ago',
      triage: { kind: 'asked', label: 'Asked a question' },
    },
    {
      id: 'ACME-API-3E7',
      title: 'Timeout calling the billing queue',
      file: 'billing/queue.ts',
      events: 48,
      users: 0,
      lastSeen: '16m ago',
      triage: { kind: 'merged', label: 'In API-29' },
    },
    {
      id: 'ACME-API-3C1',
      title: 'Null value in the invoice PDF render',
      file: 'billing/pdf.ts',
      events: 17,
      users: 4,
      lastSeen: '1h ago',
      triage: { kind: 'run', label: 'Run R-2489' },
    },
    {
      id: 'ACME-API-3B9',
      title: 'Payment webhook signature mismatch',
      file: 'payments/hooks.ts',
      events: 6,
      users: 0,
      lastSeen: '2h ago',
      triage: { kind: 'merged', label: 'In PLAT-405' },
    },
    {
      id: 'ACME-API-3F9',
      title: 'Slow query on /v1/reports',
      file: 'reports/query.ts',
      events: 22,
      users: 5,
      lastSeen: '3h ago',
      triage: { kind: 'ignored', label: 'Ignored' },
    },
    {
      id: 'ACME-API-3C8',
      title: 'ResizeObserver loop limit exceeded',
      file: 'web, browser',
      events: 30,
      users: 11,
      lastSeen: '3h ago',
      triage: { kind: 'ignored', label: 'Ignored' },
    },
    {
      id: 'ACME-API-3F6',
      title: 'Redis connection reset',
      file: 'cache/client.ts',
      events: 8,
      users: 0,
      lastSeen: '5h ago',
      triage: { kind: 'ignored', label: 'Ignored' },
    },
    {
      id: 'ACME-API-3F4',
      title: 'Unhandled rejection in the export job',
      file: 'jobs/export.ts',
      events: 3,
      users: 0,
      lastSeen: '6h ago',
      triage: { kind: 'ignored', label: 'Ignored' },
    },
  ],
};
