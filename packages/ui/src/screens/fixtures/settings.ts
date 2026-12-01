import { type ConfigChange, type ConflictSide, editConfig } from '#ui/screens/config-edit/index';
import type {
  BudgetsData,
  NotificationsData,
  PreferencesData,
  SettingsConflict,
  SettingsData,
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
  '[budgets]',
  'daily = 150',
  'monthly = 3000',
  'per_run = 12',
  'warn_at = 0.8',
  '',
  '[reminders]',
  'after = "2h"',
  'outside_hours = "next_working_morning"',
  'slack_channel = "#eng-agents"',
  'email = true',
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
  daily: {
    key: 'budgets.daily',
    label: 'Daily limit',
    help: 'Resets at midnight, Europe/Berlin',
    limitCents: 15_000,
    spentCents: 4_120,
    spentLabel: 'Today',
    share: true,
  },
  monthly: {
    key: 'budgets.monthly',
    label: 'Monthly limit',
    help: 'Resets on the 1st',
    limitCents: 300_000,
    spentCents: 194_350,
    spentLabel: 'November',
    share: true,
  },
  perRun: {
    key: 'budgets.per_run',
    label: 'Per run',
    help: 'A run that reaches it parks and asks',
    limitCents: 1_200,
    spentCents: 640,
    spentLabel: 'Highest today',
    share: false,
  },
  warnAt: '0.8',
  warnOptions: [
    { value: '0.5', label: 'At 50%' },
    { value: '0.8', label: 'At 80%' },
    { value: '0.9', label: 'At 90%' },
  ],
  parked: [],
};

/** The workspace's four model keys as .env sets them on the board: the Claude subscription works, the rest are not set. */
export const WORKSPACE_KEYS: readonly WorkspaceKey[] = [
  {
    variable: 'CLAUDE_CODE_OAUTH_TOKEN',
    label: 'Claude subscription',
    provider: 'anthropic',
    kind: 'subscription',
    state: 'active',
    checked: '10:02',
  },
  {
    variable: 'CLAUDE_CODE_OAUTH_TOKENS',
    label: 'Claude subscriptions',
    provider: 'anthropic',
    kind: 'subscription',
    state: 'unset',
  },
  {
    variable: 'ANTHROPIC_API_KEY',
    label: 'Anthropic API key',
    provider: 'anthropic',
    kind: 'api_key',
    state: 'unset',
  },
  {
    variable: 'OPENAI_API_KEY',
    label: 'OpenAI API key',
    provider: 'openai',
    kind: 'api_key',
    state: 'unset',
  },
];

export const SETTINGS: SettingsData = {
  profile: {
    email: 'ada@acme.dev',
    role: 'admin',
    signIn: { method: 'Google', domain: 'acme.dev' },
  },
  lastChanged: 'edgar.toml · last changed by Sam Ortiz, 2h ago',
  general: {
    name: 'Acme',
    timeZone: 'Europe/Berlin',
    timeZones: [
      { value: 'Europe/Berlin', label: 'Europe/Berlin, UTC+1' },
      { value: 'Europe/London', label: 'Europe/London, UTC+0' },
      { value: 'America/New_York', label: 'America/New_York, UTC−5' },
      { value: 'UTC', label: 'UTC' },
    ],
    workingHours: 'Mon-Fri 09:00-18:00',
    hours: [
      { value: 'Mon-Fri 08:30-17:30', label: 'Mon–Fri, 08:30–17:30' },
      { value: 'Mon-Fri 09:00-18:00', label: 'Mon–Fri, 09:00–18:00' },
      { value: 'Mon-Fri 10:00-19:00', label: 'Mon–Fri, 10:00–19:00' },
      { value: 'Mon-Sun 00:00-24:00', label: 'Every day, all day' },
    ],
    version: '2.0.3',
    lastCheck: '11 of 11 passed · 10:02',
  },
  budgets: BUDGETS,
  reminders: {
    slackChannel: '#eng-agents',
    email: true,
    after: '2h',
    afterOptions: [
      { value: '30m', label: '30 minutes' },
      { value: '1h', label: '1 hour' },
      { value: '2h', label: '2 hours' },
      { value: '4h', label: '4 hours' },
    ],
    outsideHours: 'The next working morning',
    example:
      'For example, a question asked on Friday at 16:30 would be due at 18:30, after hours, so the reminder goes out on Monday at 09:00.',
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
      kind: 'subscription',
      state: 'active',
      checked: '10:02',
    },
    {
      id: 'cred_openai',
      provider: 'openai',
      kind: 'api_key',
      state: 'active',
      checked: 'Yesterday',
      hint: '9xQe',
    },
  ],
  workspaceKeys: WORKSPACE_KEYS,
  pause: {},
  files: [
    { name: 'edgar.toml', language: 'toml', saved: SETTINGS_TOML },
    { name: 'edgar.config.ts', language: 'plain', saved: CONFIG_TS },
  ],
  filesWritten: 'Last written 10:14 by Ada Park, in Settings',
};

const BUDGET_META = 'edgar.toml · last changed by Ada Park, 3 Nov';

export const SETTINGS_NEAR_LIMIT: SettingsData = {
  ...SETTINGS,
  lastChanged: BUDGET_META,
  budgets: {
    ...BUDGETS,
    daily: { ...BUDGETS.daily, spentCents: 13_840 },
    notice: {
      tone: 'wait',
      lead: 'Today’s spend is $138.40 of $150.',
      text: 'At $150, new runs park until midnight. Running work carries on.',
    },
  },
};

export const SETTINGS_AT_LIMIT: SettingsData = {
  ...SETTINGS,
  lastChanged: BUDGET_META,
  budgets: {
    ...BUDGETS,
    daily: { ...BUDGETS.daily, spentCents: 15_000 },
    notice: {
      tone: 'bad',
      lead: 'The daily limit was reached at 15:42.',
      text: '3 new runs are parked: PLAT-420, API-36 and WEB-79. Running work carries on. They start at midnight, or as soon as the limit is higher.',
    },
    parked: [
      {
        ticket: 'PLAT-420',
        title: 'Remove the unused billing exports',
        source: 'From Linear, label added by Lena Roy',
        at: '15:44',
      },
      {
        ticket: 'API-36',
        title: 'Add CSV import for invoices',
        source: 'From Linear, by Sam Ortiz',
        at: '15:58',
      },
      {
        ticket: 'WEB-79',
        title: 'Show the plan name in the header',
        source: 'From the CLI, by Ada Park',
        at: '16:10',
      },
    ],
  },
};

export const SETTINGS_VIEWER: SettingsData = { ...SETTINGS, lastChanged: BUDGET_META };

const KEYS = SETTINGS.keys ?? [];

export const SETTINGS_KEYS_EMPTY: SettingsData = { ...SETTINGS, keys: [] };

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
      kind: 'subscription',
      state: 'active',
      checked: '10:02',
    },
    {
      id: 'cred_openai',
      provider: 'openai',
      kind: 'api_key',
      state: 'limited',
      limitedUntil: '15:00',
      hint: '7Lmd',
    },
    {
      id: 'cred_anthropic',
      provider: 'anthropic',
      kind: 'api_key',
      state: 'broken',
      checked: 'Nov 29',
      hint: '4F2a',
    },
    {
      id: 'cred_openai_2',
      provider: 'openai',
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

const BAD_TOML = SETTINGS_TOML.replace('monthly = 3000', 'monthly = "3k"');

export const SETTINGS_FILE_PROBLEM: SettingsData = {
  ...SETTINGS,
  files: SETTINGS.files.map((file) =>
    file.name === 'edgar.toml'
      ? {
          ...file,
          draft: BAD_TOML,
          problem: {
            line: 9,
            from: 10,
            to: 14,
            message: 'budgets.monthly must be a number, like 3000. Same message as edgar doctor.',
          },
        }
      : file,
  ),
};

const HOURS = 'Mon-Fri 08:30-17:30';

export const SETTINGS_SAVED: SettingsData = {
  ...SETTINGS,
  lastChanged: 'edgar.toml · last changed by you, just now',
  justChanged: { key: 'workspace.working_hours', note: 'Changed by you just now' },
  general: { ...SETTINGS.general, workingHours: HOURS },
  files: SETTINGS.files.map((file) =>
    file.name === 'edgar.toml'
      ? { ...file, saved: editConfig(SETTINGS_TOML, 'workspace.working_hours', HOURS).after }
      : file,
  ),
};

/** A setting edited in Settings: the diff and CLI twin come from the real file. */
export const settingsChange = (
  key: string,
  value: string,
  where: string,
  state: ConfigChange['state'] = { kind: 'editing' },
  effect?: string,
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

export const PER_RUN_REFUSED = settingsChange('budgets.per_run', '200', 'Budgets', {
  kind: 'refused',
  reason: 'Can’t be more than the daily limit of $150. A single run could spend the whole day.',
  fixLabel: 'Use $12',
  steps: [
    { label: '1. Check the new value', mark: 'fail', note: 'refused' },
    { label: '2. Write edgar.toml', mark: 'skip', note: 'not run' },
    { label: '3. Run edgar doctor', mark: 'skip', note: 'not run' },
    { label: '4. Reload settings', mark: 'skip', note: 'not run' },
  ],
  doctor: [
    { text: '$ edgar config set budgets.per_run 200', tone: 'muted' },
    { text: 'error: budgets.per_run (200) is more than', tone: 'bad' },
    { text: '       budgets.daily (150)', tone: 'bad' },
    { text: 'fix:   lower it, for example' },
    { text: '       edgar config set budgets.per_run 12' },
    { text: '   or  raise the daily limit first' },
    { text: '       edgar config set budgets.daily 250' },
  ],
});

export const CHANNEL_ROLLED_BACK = settingsChange(
  'reminders.slack_channel',
  '#eng-alerts',
  'Reminders',
  {
    kind: 'rolled-back',
    summary:
      'Reminders still go to #eng-agents. The channel exists, but the EDGAR app can’t post in it yet.',
    steps: [
      { label: '1. Check the new value', mark: 'done', note: 'passed' },
      { label: '2. Write edgar.toml', mark: 'done', note: '10:31:10' },
      { label: '3. Run edgar doctor', mark: 'fail', note: '1 failed' },
      { label: '4. Put the old file back', mark: 'done', note: '10:31:12' },
    ],
    doctor: [
      { text: '✕ slack: the EDGAR app is not in #eng-alerts', tone: 'bad' },
      { text: 'fix: in Slack, open #eng-alerts and type' },
      { text: '     /invite @edgar' },
      { text: '     then save again' },
    ],
  },
);

export const CHANNEL_MINE = settingsChange('reminders.slack_channel', '#agents-ops', 'Reminders');

const side = (channel: string, note: string): ConflictSide => ({
  diff: {
    lines: [
      { kind: 'context', number: 14, text: 'after = "2h"' },
      { kind: 'add', number: 16, text: `slack_channel = "${channel}"` },
    ],
    added: 1,
    removed: 0,
  },
  note,
});

export const SETTINGS_CONFLICT: SettingsConflict = {
  file: 'edgar.toml',
  description:
    'Someone used the CLI at 10:12 and changed the same line you did. Pick one; the other is dropped. Either way the check runs before anything is written.',
  theirs: side('#eng-alerts', 'Written 10:12 by edgar config set'),
  yours: side('#agents-ops', 'Changed here at 10:09'),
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

/** Sam's notification choices with Slack linked, as the board draws them. */
export const NOTIFICATIONS: NotificationsData = {
  slack: { linked: true, handle: 'sam.ortiz' },
  email: 'sam.ortiz@acme.dev',
  when: {
    waiting: { slack: true, email: false },
    finished: { slack: true, email: false },
    failed: { slack: true, email: true },
    keyRefused: { slack: false, email: true },
    dailySummary: { slack: false, email: true },
  },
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
