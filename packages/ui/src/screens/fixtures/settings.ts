import { type ConfigChange, type ConflictSide, editConfig } from '#ui/screens/config-edit/index';
import type {
  AuditData,
  AuditRow,
  BudgetsData,
  NotificationsData,
  PreferencesData,
  SettingsConflict,
  SettingsData,
  KeyProvider,
  WorkspaceKey,
} from '#ui/screens/settings/index';

/** edgar.toml as the deployment has it. */
export const SETTINGS_TOML = [
  '# EDGAR settings. Change them here, in Settings, or with `edgar config set`.',
  '[workspace]',
  'name = "Acme"',
  'time_zone = "Europe/Berlin"',
  'working_hours = "Mon-Fri 09:00-18:00"',
  '',
  '[limits]',
  'daily_usd = 150',
  'monthly_usd = 3000',
  'run_usd = 12',
  '',
  '[reminders]',
  'enabled = true',
  'first_after = "1h"',
  'every = "4h"',
  'quiet = "20:00-08:00"',
  '',
  '[models]',
  'anthropic = { key = "secret:ANTHROPIC_API_KEY" }',
  'openai = { key = "secret:OPENAI_API_KEY" }',
].join('\n');

const CONFIG_TS = [
  "import { defineConfig, secret } from '@edgar/core'",
  "import { github } from '@edgar/github'",
  "import { linear } from '@edgar/linear'",
  "import { slack } from '@edgar/slack'",
  '',
  'export default defineConfig({',
  "  tracker: linear({ teams: ['PLAT', 'API', 'WEB'] }),",
  "  repositories: [github({ repo: 'acme/api' }), github({ repo: 'acme/web' })],",
  "  channels: [slack({ channel: '#eng-agents' })],",
  "  models: { anthropic: secret('ANTHROPIC_API_KEY'), openai: secret('OPENAI_API_KEY') },",
  '})',
].join('\n');

const BUDGETS: BudgetsData = {
  zone: 'UTC',
  daily: '150',
  monthly: '3000',
  perRun: '12',
  spentCents: 8_420,
};

/** The model providers a key may be stored for, as the two built-in extensions declare them. */
export const KEY_PROVIDERS: readonly KeyProvider[] = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    labels: { api_key: 'Anthropic API key', subscription: 'Claude subscription' },
    subscription: 'token',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    labels: { api_key: 'OpenAI API key', subscription: 'ChatGPT login' },
    subscription: 'login',
  },
];

/** The workspace's four model keys as .env sets them on the board: the Claude subscription works, the rest are not set. */
export const WORKSPACE_KEYS: readonly WorkspaceKey[] = [
  {
    variable: 'CLAUDE_CODE_OAUTH_TOKEN',
    label: 'Claude subscription',
    provider: 'anthropic',

    providerName: 'Anthropic',

    kind: 'subscription',
    state: 'active',
    checked: '10:02',
  },
  {
    variable: 'CLAUDE_CODE_OAUTH_TOKENS',
    label: 'Claude subscription',
    provider: 'anthropic',

    providerName: 'Anthropic',

    kind: 'subscription',
    state: 'unset',
  },
  {
    variable: 'ANTHROPIC_API_KEY',
    label: 'Anthropic API key',
    provider: 'anthropic',

    providerName: 'Anthropic',

    kind: 'api_key',
    state: 'unset',
  },
  {
    variable: 'OPENAI_API_KEY',
    label: 'OpenAI API key',
    provider: 'openai',

    providerName: 'OpenAI',

    kind: 'api_key',
    state: 'unset',
  },
];

/** One audit row whose open line names who made it from the web. */
const auditRow = (
  id: string,
  when: string,
  change: string,
  kind: AuditRow['kind'],
  key: string,
  before: string,
  after: string,
  line = `${key} · ${before} → ${after}`,
): AuditRow => ({
  id,
  when,
  who: 'Ada Park',
  change,
  line,
  kind,
  detail: {
    key,
    lines: [
      ['before', before],
      ['after', after],
      ['from', 'the web, Ada Park'],
    ],
  },
});

/** The first page of the audit log, the last 30 days, as the board has it. */
export const AUDIT: AuditData = {
  rows: [
    auditRow(
      'a1',
      'Today 14:02',
      'Changed the role of Theo Grant',
      'member',
      'theo@acme.dev',
      'Operator',
      'Viewer',
      'Operator → Viewer',
    ),
    auditRow(
      'a2',
      'Today 13:47',
      'Invited priya@acme.dev',
      'invitation',
      'priya@acme.dev',
      '',
      'Operator',
      'as Operator',
    ),
    auditRow(
      'a3',
      'Today 11:20',
      'Changed the per-run budget',
      'setting',
      'limits.run_usd',
      '25',
      '40',
    ),
    auditRow(
      'a4',
      'Today 09:05',
      'Changed the daily budget',
      'setting',
      'limits.daily_usd',
      '120',
      '150',
    ),
    auditRow(
      'a5',
      'Yesterday 18:31',
      'Removed Jon Bell',
      'member',
      'jon@acme.dev',
      'Viewer',
      '',
      'was Viewer',
    ),
    {
      id: 'a6',
      when: 'Yesterday 16:12',
      who: 'Ada Park',
      change: 'Revoked the invitation for kai@acme.dev',
      kind: 'invitation',
      detail: { key: 'kai@acme.dev', lines: [['from', 'the web, Ada Park']] },
    },
    {
      ...auditRow(
        'a7',
        'Yesterday 10:58',
        'Resumed new work',
        'setting',
        'pause.enabled',
        'on',
        'off',
      ),
      who: 'edgar CLI',
      detail: {
        key: 'pause.enabled',
        lines: [
          ['before', 'on'],
          ['after', 'off'],
          ['from', 'edgar CLI'],
        ],
      },
    },
    {
      ...auditRow(
        'a8',
        'Yesterday 10:44',
        'Paused new work',
        'setting',
        'pause.enabled',
        'off',
        'on',
      ),
      who: 'edgar CLI',
      detail: {
        key: 'pause.enabled',
        lines: [
          ['before', 'off'],
          ['after', 'on'],
          ['reason', 'Deploying'],
          ['from', 'edgar CLI'],
        ],
      },
    },
    auditRow(
      'a9',
      'Nov 28 17:02',
      'Tested the workspace OpenAI API key',
      'key',
      'OPENAI_API_KEY',
      '',
      'Works',
      'Works',
    ),
    auditRow(
      'a10',
      'Nov 28 15:40',
      'Changed the reminder interval',
      'setting',
      'reminders.after',
      '2h',
      '4h',
    ),
  ],
  count: 184,
  query: { since: 'month', page: 1, size: 10 },
  people: [
    { value: 'ada@acme.dev', label: 'Ada Park' },
    { value: 'sam@acme.dev', label: 'Sam Ortiz' },
    { value: 'lena@acme.dev', label: 'Lena Roy' },
    { value: 'theo@acme.dev', label: 'Theo Grant' },
  ],
};

export const SETTINGS: SettingsData = {
  profile: {
    email: 'ada@acme.dev',
    role: 'admin',
    signIn: { method: 'Google', domain: 'acme.dev' },
  },
  lastChanged: 'edgar.toml · last changed by Sam Ortiz, 2h ago',
  general: {
    name: 'acme',
    title: 'Acme Robotics',
    publicAddress: 'https://edgar.acme.dev',
    signIn: 'Google IAP, local CLI',
    timeZone: 'Europe/Berlin · UTC+1',
    workingHours: 'Mon-Fri 09:00-18:00',
    hours: [
      { value: 'Mon-Fri 08:30-17:30', label: 'Mon–Fri, 08:30–17:30' },
      { value: 'Mon-Fri 09:00-18:00', label: 'Mon–Fri, 09:00–18:00' },
      { value: 'Mon-Fri 10:00-19:00', label: 'Mon–Fri, 10:00–19:00' },
      { value: 'Mon-Sun 00:00-24:00', label: 'Every day, all day' },
    ],
    version: '2.14.0',
    lastCheck: '11 of 11 passed · 10:02',
  },
  budgets: BUDGETS,
  reminders: {
    enabled: true,
    firstAfter: '1h',
    every: '4h',
    quiet: '20:00-08:00',
    zone: 'Europe/Berlin · UTC+1',
  },
  signIn: {
    methods: [
      { name: 'Google IAP', source: 'Extension google-iap', state: 'pass' },
      {
        name: 'Local CLI',
        source: 'Built in · the edgar command on the machine that runs EDGAR',
        state: 'pass',
      },
    ],
    defaultRole: 'none',
    invitationDays: '7',
  },
  members: [
    {
      id: 'ada',
      name: 'Ada Park',
      email: 'ada@acme.dev',
      role: 'admin',
      lastActive: 'Active now',
      addedBy: 'Set up the workspace, 3 Nov',
      you: true,
    },
    {
      id: 'sam',
      name: 'Sam Ortiz',
      email: 'sam@acme.dev',
      role: 'operator',
      lastActive: '12m ago',
      addedBy: 'Ada Park, 3 Nov',
    },
    {
      id: 'lena',
      name: 'Lena Roy',
      email: 'lena@acme.dev',
      role: 'operator',
      lastActive: '1h ago',
      addedBy: 'Ada Park, 5 Nov',
      removal: {
        what: 'Lena loses access at once and is signed out everywhere. The 2 runs she started keep going and stay in history under her name. Questions waiting on her go to the other operators.',
        after: 'You can invite her again later.',
      },
    },
    {
      id: 'theo',
      name: 'Theo Grant',
      email: 'theo@acme.dev',
      role: 'viewer',
      lastActive: 'Yesterday',
      addedBy: 'Sam Ortiz, 18 Nov',
    },
  ],
  invites: [
    { email: 'noor@acme.dev', role: 'operator', left: '6 days left', addedBy: 'Ada Park, today' },
  ],
  keys: [
    {
      id: 'cred_anthropic',
      provider: 'anthropic',

      providerName: 'Anthropic',

      label: 'Claude subscription',

      kind: 'subscription',
      state: 'active',
      checked: '10:02',
    },
    {
      id: 'cred_openai',
      provider: 'openai',

      providerName: 'OpenAI',

      label: 'OpenAI API key',

      kind: 'api_key',
      state: 'active',
      checked: 'Yesterday',
      hint: '9xQe',
    },
  ],
  providers: KEY_PROVIDERS,
  connections: {
    address: 'https://edgar.acme.dev/mcp',
    tokens: [
      { id: 'tok_laptop', name: 'laptop', access: 'write', created: 'Mon', lastUsed: '10:02' },
      { id: 'tok_ci', name: 'review bot', access: 'read', created: 'Yesterday' },
    ],
  },
  workspaceKeys: WORKSPACE_KEYS,
  pause: {},
  files: {
    config: CONFIG_TS,
    toml: SETTINGS_TOML,
    variables: [
      { name: 'ANTHROPIC_API_KEY', set: false },
      { name: 'CLAUDE_CODE_OAUTH_TOKEN', set: true },
      { name: 'EDGAR_APPLICATION_DATABASE_URL', set: true },
      { name: 'EDGAR_DATABASE_URL', set: true },
      { name: 'EDGAR_SECRET_KEY', set: true },
      { name: 'GITHUB_TOKEN', set: true },
      { name: 'LINEAR_API_KEY', set: true },
      { name: 'OPENAI_API_KEY', set: false },
      { name: 'SLACK_BOT_TOKEN', set: true },
    ],
  },
  audit: AUDIT,
};

const BUDGET_META = 'edgar.toml · last changed by Ada Park, 3 Nov';

export const SETTINGS_VIEWER: SettingsData = { ...SETTINGS, lastChanged: BUDGET_META };

const KEYS = SETTINGS.keys ?? [];

export const SETTINGS_KEYS_EMPTY: SettingsData = { ...SETTINGS, keys: [] };

/** No personal access tokens yet, and no public address to put in the command. */
export const SETTINGS_TOKENS_EMPTY: SettingsData = {
  ...SETTINGS,
  connections: { address: null, tokens: [] },
};

export const SETTINGS_KEYS_FAILED: SettingsData = { ...SETTINGS, keys: undefined };

export const SETTINGS_KEY_LIMITED: SettingsData = {
  ...SETTINGS,
  keys: KEYS.map((key) =>
    key.provider === 'anthropic' ? { ...key, state: 'limited', limitedUntil: '16:00' } : key,
  ),
};

export const SETTINGS_KEY_BROKEN: SettingsData = {
  ...SETTINGS,
  keys: KEYS.map((key) => (key.provider === 'openai' ? { ...key, state: 'broken' } : key)),
};

/** An Admin sees every member's keys, and can test or remove only their own. */
/** Four keys of one person in every state, as the canvas draws them: working, limited, refused, and one more working. */
export const SETTINGS_KEYS_MIXED: SettingsData = {
  ...SETTINGS,
  keys: [
    {
      id: 'cred_claude',
      provider: 'anthropic',

      providerName: 'Anthropic',

      label: 'Claude subscription',

      kind: 'subscription',
      state: 'active',
      checked: '10:02',
    },
    {
      id: 'cred_openai',
      provider: 'openai',

      providerName: 'OpenAI',

      label: 'OpenAI API key',

      kind: 'api_key',
      state: 'limited',
      limitedUntil: '15:00',
      hint: '7Lmd',
    },
    {
      id: 'cred_anthropic',
      provider: 'anthropic',

      providerName: 'Anthropic',

      label: 'Anthropic API key',

      kind: 'api_key',
      state: 'broken',
      checked: 'Nov 29',
      hint: '4F2a',
    },
    {
      id: 'cred_openai_2',
      provider: 'openai',

      providerName: 'OpenAI',

      label: 'OpenAI API key',

      kind: 'api_key',
      state: 'active',
      checked: 'Nov 28',
      hint: 'c81T',
    },
  ],
};

const NO_CHECKS = [
  'billing',
  'search',
  'workers',
  'deploy',
  'web',
  'mobile',
  'payments',
  'docs',
  'api',
  'queue',
  'mail',
  'admin',
].map((project) => ({
  name: `Project ${project} has repositories but no [[checks]], so its pull requests open with no test run first.`,
  state: 'wait' as const,
  group: 'projects',
  output: { error: `Add a [[checks]] entry to projects/${project}/edgar.toml.` },
}));

const VARIABLES = [
  ['EDGAR_WORKSPACE', true],
  ['EDGAR_PORT', true],
  ['EDGAR_SECRET_KEY', true],
  ['EDGAR_DATABASE_URL', true],
  ['GITHUB_TOKEN', true],
  ['LINEAR_API_KEY', true],
  ['EDGAR_URL', false],
  ['EDGAR_TOKEN', false],
] as const;

/** A doctor report as the server gives it: many lines per check, twelve projects to look at. */
export const SETTINGS_CHECKS: SettingsData = {
  ...SETTINGS,
  general: {
    ...SETTINGS.general,
    lastCheck: '10 of 24 passed, 12 to look at, 2 skipped · 10:02',
    lastCheckWarned: true,
    checks: [
      { name: 'acme, 7 projects', state: 'ok', group: 'workspace' },
      ...NO_CHECKS,
      { name: 'implementer, planner, reviewer, triage', state: 'ok', group: 'agents' },
      { name: 'github 0.1.0, linear 0.1.0, slack 0.1.0', state: 'ok', group: 'extensions' },
      ...VARIABLES.map(([variable, set]) => ({
        name: set ? `${variable} set, from the process` : `${variable} not set`,
        state: set ? ('ok' as const) : ('skip' as const),
        group: 'environment',
      })),
      { name: 'Postgres 18; vector 0.8.6', state: 'ok', group: 'database' },
    ],
  },
};

export const SETTINGS_PAUSED: SettingsData = {
  ...SETTINGS,
  pause: {
    paused: { by: 'Ada Park', at: '14:20', reason: 'Moving the database tonight', waiting: 3 },
  },
};

/** A deployment whose root holds no edgar.config.ts. */
export const SETTINGS_FILES_ABSENT: SettingsData = {
  ...SETTINGS,
  files: { ...SETTINGS.files, config: undefined },
};

const HOURS = 'Mon-Fri 08:30-17:30';

export const SETTINGS_SAVED: SettingsData = {
  ...SETTINGS,
  lastChanged: 'edgar.toml · last changed by you, just now',
  justChanged: { key: 'workspace.working_hours', note: 'Changed by you just now' },
  general: { ...SETTINGS.general, workingHours: HOURS },
  files: {
    ...SETTINGS.files,
    toml: editConfig(SETTINGS_TOML, 'workspace.working_hours', HOURS).after,
  },
};

/** A setting edited in Settings: the diff and CLI twin come from the real file. */
export const settingsChange = (
  key: string,
  value: string,
  where: string,
  state: ConfigChange['state'] = { kind: 'editing' },
  effect?: string,
  problem?: string,
): ConfigChange => {
  const edit = editConfig(SETTINGS_TOML, key, value);
  return {
    key,
    value,
    file: 'edgar.toml',
    where,
    diff: edit.diff,
    command: edit.command,
    effect,
    problem,
    state,
  };
};

export const HOURS_EFFECT =
  'Reminders held for the morning go out at 08:30 instead of 09:00. Nothing else changes.';

export const HOURS_CHANGE = settingsChange(
  'workspace.working_hours',
  HOURS,
  'General',
  { kind: 'editing' },
  HOURS_EFFECT,
);

export const HOURS_SAVING = settingsChange('workspace.working_hours', HOURS, 'General', {
  kind: 'saving',
  steps: [
    { label: '1. Check the new value', mark: 'done', note: 'passed' },
    { label: '2. Write edgar.toml', mark: 'done', note: '10:14:02' },
    { label: '3. Run edgar doctor', mark: 'go', note: '7 of 11' },
    { label: '4. Reload settings', mark: 'todo' },
  ],
});

export const HOURS_SAVED = settingsChange('workspace.working_hours', HOURS, 'General', {
  kind: 'saved',
  by: 'by you at 10:14',
  summary: 'Working hours are now Mon–Fri, 08:30–17:30. The change is in history under your name.',
  steps: [
    { label: '1. Check the new value', mark: 'done', note: 'passed' },
    { label: '2. Write edgar.toml', mark: 'done', note: '10:14:02' },
    { label: '3. Run edgar doctor', mark: 'done', note: '11 of 11' },
    { label: '4. Reload settings', mark: 'done', note: '10:14:05' },
  ],
});

export const PER_RUN_REFUSED = settingsChange('limits.run_usd', '200', 'Budgets', {
  kind: 'refused',
  reason: 'Can’t be more than the daily budget of $150. A single run could spend the whole day.',
  fixLabel: 'Use $12',
  steps: [
    { label: '1. Check the new value', mark: 'fail', note: 'refused' },
    { label: '2. Write edgar.toml', mark: 'skip', note: 'not run' },
    { label: '3. Run edgar doctor', mark: 'skip', note: 'not run' },
    { label: '4. Reload settings', mark: 'skip', note: 'not run' },
  ],
  doctor: [
    { text: '$ edgar config set limits.run_usd 200', tone: 'muted' },
    { text: 'error: limits.run_usd (200) is more than', tone: 'bad' },
    { text: '       limits.daily_usd (150)', tone: 'bad' },
    { text: 'fix:   lower it, for example' },
    { text: '       edgar config set limits.run_usd 12' },
    { text: '   or  raise the daily budget first' },
    { text: '       edgar config set limits.daily_usd 250' },
  ],
});

export const QUIET_ROLLED_BACK = settingsChange('reminders.quiet', '22:00-07:00', 'Reminders', {
  kind: 'rolled-back',
  summary: 'Quiet hours are still 20:00 to 08:00. The new value did not pass the check.',
  steps: [
    { label: '1. Check the new value', mark: 'done', note: 'passed' },
    { label: '2. Write edgar.toml', mark: 'done', note: '10:31:10' },
    { label: '3. Run edgar doctor', mark: 'fail', note: '1 failed' },
    { label: '4. Put the old file back', mark: 'done', note: '10:31:12' },
  ],
  doctor: [
    { text: '✕ edgard: EDGAR_TIME_ZONE is not a time zone', tone: 'bad' },
    { text: 'fix: set EDGAR_TIME_ZONE in .env to a zone' },
    { text: '     such as Europe/Berlin, restart edgard,' },
    { text: '     then save again' },
  ],
});

export const EVERY_MINE = settingsChange('reminders.every', '2h', 'Reminders');

const side = (every: string, note: string): ConflictSide => ({
  diff: {
    lines: [
      { kind: 'context', number: 14, text: 'first_after = "1h"' },
      { kind: 'remove', number: 15, text: 'every = "4h"' },
      { kind: 'add', number: 15, text: `every = "${every}"` },
    ],
    added: 1,
    removed: 1,
  },
  note,
});

export const SETTINGS_CONFLICT: SettingsConflict = {
  file: 'edgar.toml',
  description:
    'Someone used the CLI at 10:12 and changed the same line you did. Pick one; the other is dropped. Either way the check runs before anything is written.',
  theirs: side('8h', 'Written 10:12 by edgar config set'),
  yours: side('2h', 'Changed here at 10:09'),
};

/** Sam's own settings: an Operator signed in with Google. */
export const SETTINGS_OPERATOR: SettingsData = {
  ...SETTINGS,
  profile: {
    email: 'sam.ortiz@acme.dev',
    name: 'Sam Ortiz',
    workspace: 'Acme Robotics',
    role: 'operator',
    signIn: { method: 'Google', domain: 'acme.dev' },
  },
};

/** The display choices as a browser that never changed them has them. */
export const PREFERENCES: PreferencesData = {
  theme: 'system',
  timeZone: 'workspace',
  timeZones: [
    { value: 'workspace', label: 'Workspace default · Europe/Berlin' },
    { value: 'America/New_York', label: 'America/New_York' },
    { value: 'Asia/Tokyo', label: 'Asia/Tokyo' },
    { value: 'Europe/London', label: 'Europe/London' },
  ],
  startPage: 'home',
  startPages: [
    { value: 'home', label: 'Home' },
    { value: 'runs', label: 'Runs' },
    { value: 'chat', label: 'Chat' },
  ],
};

/** Sam's notification choices with Slack, the mounted chat service, linked, as the board draws them. */
export const NOTIFICATIONS: NotificationsData = {
  chat: { linked: true, handle: 'Sam Ortiz' },
  chatService: 'Slack',
  email: 'sam.ortiz@acme.dev',
  when: {
    waiting: { chat: true, email: false },
    finished: { chat: true, email: false },
    failed: { chat: true, email: true },
    keyRefused: { chat: false, email: true },
    dailySummary: { chat: false, email: true },
  },
  reviewLevel: null,
};

/** A workspace whose .env sets no model key, so no row can be tested. */
export const SETTINGS_WORKSPACE_KEYS_UNSET: SettingsData = {
  ...SETTINGS,
  workspaceKeys: WORKSPACE_KEYS.map((key): WorkspaceKey => ({
    ...key,
    state: 'unset',
    checked: undefined,
  })),
};

/** The workspace's model keys did not load. */
export const SETTINGS_WORKSPACE_KEYS_FAILED: SettingsData = {
  ...SETTINGS,
  workspaceKeys: undefined,
};
