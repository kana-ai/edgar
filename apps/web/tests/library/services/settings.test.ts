import type { Outcome, OutputOf } from '@edgar/contracts';
import type { NotificationsData, SaveMark, SaveStep } from '@edgar/ui/screens';
import { describe, expect, test } from 'bun:test';
import { accepted, refused, routedClient } from '#tests/fixtures/runs';
import {
  adminOf,
  adminPages,
  budgetsOf,
  remindersOf,
  signInOf,
  changeStateOf,
  conflictOf,
  deniedOf,
  invitationsOf,
  keysOf,
  connectionsOf,
  loadSettings,
  memberPages,
  pageOf,
  pauseOf,
  pauseReasonOf,
  savedOf,
  settingProblemOf,
  settingsOf,
  testNoteOf,
  workspaceKeysOf,
  withGrant,
} from '#web/library/services/settings';

/** The signed-in admin, as the shell reads her. */
const ada = { email: 'ada@example.com', role: 'admin' } as const;

const content = [
  '[workspace]',
  'name = "acme"',
  'projects = ["web"]',
  '',
  '[[access.grants]]',
  'email = "ada@example.com"',
  'role = "admin"',
  '',
  '[[access.grants]]',
  'email = "cy@example.com"',
  'role = "operator"',
  '',
  '[[access.grants]]',
  'email = "bo@example.com"',
  'role = "operator"',
  'project = "web"',
  '',
  '[[access.grants]]',
  'email = "dee@example.com"',
  'role = "none"',
  '',
  '[server]',
  'port = 4100',
  '',
].join('\n');
type CredentialRow = OutputOf<'credentialsList'>['credentials'][number];
const sha256 = 'a'.repeat(64);
const rule = 'Use lowercase letters, digits and dashes, starting with a letter or digit.';
const settings: OutputOf<'settings'> = {
  deployment: { release: '2.14.0', publicAddress: 'https://edgar.example.com' },
  files: [{ file: 'edgar.toml', sha256, content }],
  variables: [
    { name: 'EDGAR_DATABASE_URL', set: true },
    { name: 'OPENAI_API_KEY', set: false },
  ],
  report: {
    ok: false,
    checks: [
      { name: 'workspace', status: 'pass', detail: 'loads' },
      { name: 'database', status: 'fail', detail: 'unset', fix: 'Set it.' },
      { name: 'environment', status: 'warn', detail: 'open to others' },
      { name: 'environment', status: 'skip', detail: 'EDGAR_SOCKET not set' },
    ],
  },
};
const members: OutputOf<'members'> = {
  members: [
    { email: 'ada@example.com', role: 'admin', lastSeenAt: null },
    { email: 'bo@example.com', role: 'none', lastSeenAt: '2026-11-20T10:00:00.000Z' },
    { email: 'dee@example.com', role: 'operator', lastSeenAt: null },
  ],
  count: 3,
  nextCursor: null,
};
const doctor: OutputOf<'doctor'> = {
  ok: false,
  checks: [
    { name: 'environment', status: 'skip', detail: 'EDGAR_SOCKET not set' },
    { name: 'database', status: 'fail', detail: 'unset', fix: 'Set it.' },
  ],
  count: 4,
  nextCursor: '000001',
};
const removal = (email: string) => ({
  what: `${email} loses access at their next request.`,
  after: 'The model keys they stored are retired; runs they started keep going.',
});

describe('pageOf', () => {
  test('keeps a page the person may open and opens their first page otherwise', () => {
    expect([
      pageOf('members', adminPages),
      pageOf('keys', adminPages),
      pageOf('budgets', adminPages),
      pageOf(undefined, adminPages),
      pageOf('members', memberPages),
      pageOf(undefined, memberPages),
    ]).toEqual(['members', 'keys', 'budgets', 'profile', 'profile', 'profile']);
  });
});

describe('deniedOf', () => {
  test('names a workspace page the person may not open, and nothing for their own pages, an admin, or an unknown page', () => {
    expect([
      deniedOf('members', memberPages),
      deniedOf('general', memberPages),
      deniedOf('keys', memberPages),
      deniedOf('members', adminPages),
      deniedOf('budgets', memberPages),
      deniedOf('audit', memberPages),
      deniedOf('signin', memberPages),
      deniedOf(undefined, memberPages),
    ]).toEqual([
      'members',
      'general',
      undefined,
      undefined,
      'budgets',
      'audit',
      'signin',
      undefined,
    ]);
  });
});

describe('adminOf', () => {
  const member = (email: string, role: 'viewer' | 'operator' | 'admin') => ({
    email,
    role,
    lastSeenAt: null,
  });

  test('names the first admin by their email', async () => {
    const { client, asked } = routedClient(() =>
      accepted({
        members: [member('sam@example.com', 'operator'), member('ada.park@example.com', 'admin')],
        count: 2,
        nextCursor: null,
      }),
    );
    expect(await adminOf(client)).toBe('ada.park');
    expect(asked).toEqual(['/v1/members?limit=200']);
  });

  test('says an Admin when none is listed or the members are refused', async () => {
    const none = routedClient(() =>
      accepted({ members: [member('sam@example.com', 'operator')], count: 1, nextCursor: null }),
    );
    expect([await adminOf(none.client), await adminOf(routedClient(() => refused).client)]).toEqual(
      ['an Admin', 'an Admin'],
    );
  });
});

describe('pages', () => {
  test('lists every backed page for an admin and only their own pages for anyone else, in the nav order', () => {
    expect([adminPages, memberPages]).toEqual([
      [
        'profile',
        'preferences',
        'notifications',
        'keys',
        'connections',
        'general',
        'members',
        'signin',
        'models',
        'budgets',
        'reminders',
        'pause',
        'files',
        'audit',
      ],
      ['profile', 'preferences', 'notifications', 'keys', 'connections'],
    ]);
  });
});

describe('pauseOf', () => {
  const now = new Date('2026-11-29T15:00:00Z');
  const entry = {
    by: 'Ada',
    at: '2026-11-29T14:20:00Z',
    reason: 'Upgrading the database',
    resumedBy: null,
    resumedAt: null,
  };
  const answer = { paused: entry, allowed: null, waiting: 3, running: 2, lately: [entry] };

  test('shows who paused today, at what clock, why and how many runs wait', () => {
    expect(pauseOf(answer, now, 'UTC')).toEqual({
      paused: { by: 'Ada', at: '14:20', reason: 'Upgrading the database', waiting: 3 },
    });
  });

  test('keeps one waiting run as one, and names the day of a pause before today', () => {
    const earlier = { ...entry, at: '2026-11-27T09:05:00Z' };
    expect(pauseOf({ ...answer, paused: earlier, waiting: 1 }, now, 'UTC')).toEqual({
      paused: { by: 'Ada', at: '2026-11-27 09:05', reason: 'Upgrading the database', waiting: 1 },
    });
  });

  test('shows nothing paused once resumed', () => {
    expect(
      pauseOf({ paused: null, allowed: null, waiting: 0, running: 1, lately: [entry] }, now, 'UTC'),
    ).toEqual({});
  });
});

describe('pauseReasonOf', () => {
  test('sends the typed reason, or a plain stand-in when none was typed', () => {
    expect([pauseReasonOf('Moving the database'), pauseReasonOf('')]).toEqual([
      'Moving the database',
      'No reason given',
    ]);
  });
});

describe('settingsOf', () => {
  test('reads the name from edgar.toml, counts the checks with the skipped ones, lists members with the roles the server gives and invites from the grants', () => {
    const data = settingsOf(settings, members, ada, doctor, 'Europe/Berlin');
    expect({
      profile: data.profile,
      lastChanged: data.lastChanged,
      general: data.general,
      members: data.members,
      invites: data.invites,
      files: data.files,
    }).toEqual({
      profile: { ...ada, workspace: 'acme' },
      lastChanged: 'edgar.toml',
      general: {
        name: 'acme',
        publicAddress: 'https://edgar.example.com',
        timeZone: 'Europe/Berlin',
        version: '2.14.0',
        lastCheck: '1 of 4 passed, 1 to look at, 1 skipped',
        lastCheckFailed: true,
        lastCheckWarned: true,
        checks: [
          { name: 'EDGAR_SOCKET not set', state: 'skip', group: 'environment' },
          { name: 'unset', state: 'bad', group: 'database', output: { error: 'Set it.' } },
        ],
      },
      members: [
        {
          id: 'ada@example.com',
          name: 'ada',
          email: 'ada@example.com',
          role: 'admin',
          lastActive: 'Not recorded',
          addedBy: 'edgar.toml',
          you: true,
          removal: removal('ada@example.com'),
        },
        {
          id: 'bo@example.com',
          name: 'bo',
          email: 'bo@example.com',
          role: 'viewer',
          lastActive: '2026-11-20',
          addedBy: 'edgar.toml',
          you: false,
          removal: removal('bo@example.com'),
        },
        {
          id: 'dee@example.com',
          name: 'dee',
          email: 'dee@example.com',
          role: 'operator',
          lastActive: 'Not recorded',
          addedBy: 'edgar.toml',
          you: false,
          removal: removal('dee@example.com'),
        },
      ],
      invites: [
        {
          email: 'cy@example.com',
          role: 'operator',
          left: 'Not signed in yet',
          addedBy: 'edgar.toml',
        },
      ],
      files: {
        config: undefined,
        toml: content,
        variables: [
          { name: 'EDGAR_DATABASE_URL', set: true },
          { name: 'OPENAI_API_KEY', set: false },
        ],
      },
    });
  });

  test('shows edgar.config.ts as the root holds it', () => {
    const code = 'export default {};\n';
    const data = settingsOf(
      {
        deployment: { release: '2.14.0' },
        files: [
          { file: 'edgar.toml', sha256, content },
          { file: 'edgar.config.ts', sha256: 'b'.repeat(64), content: code },
        ],
        variables: [],
        report: { ok: true, checks: [] },
      },
      undefined,
      ada,
      undefined,
      'UTC',
    );
    expect(data.files).toEqual({ config: code, toml: content, variables: [] });
  });

  test('shows the title people read, in the page and the profile, and keeps the slug apart', () => {
    const data = settingsOf(
      {
        deployment: { release: '2.14.0' },
        files: [
          {
            file: 'edgar.toml',
            sha256,
            content: '[workspace]\nname = "acme"\ntitle = "Acme Robotics"\n',
          },
        ],
        variables: [],
        report: { ok: true, checks: [] },
      },
      undefined,
      ada,
      undefined,
      'UTC',
    );
    expect([data.general.name, data.general.title, data.profile.workspace]).toEqual([
      'acme',
      'Acme Robotics',
      'Acme Robotics',
    ]);
  });

  test('reads an empty name when edgar.toml names none and lists no members when they were refused', () => {
    const data = settingsOf(
      {
        deployment: { release: '2.14.0' },
        files: [{ file: 'edgar.toml', sha256, content: '[server]\nname = "x"\n' }],
        variables: [],
        report: { ok: true, checks: [] },
      },
      undefined,
      ada,
      undefined,
      'UTC',
    );
    expect([data.general, data.members]).toEqual([
      {
        name: '',
        publicAddress: null,
        timeZone: 'UTC',
        version: '2.14.0',
        lastCheck: '0 of 0 passed',
        lastCheckFailed: false,
        lastCheckWarned: false,
      },
      [],
    ]);
  });
});

describe('budgetsOf', () => {
  const usage = (daily: number | undefined): OutputOf<'usage'> => ({
    rows: [],
    count: 0,
    totalCents: 900,
    nextCursor: null,
    ...(daily === undefined
      ? {}
      : {
          limits: {
            daily: { capCents: 15_000, spentCents: daily },
            monthly: { capCents: null, spentCents: daily },
            held: false,
          },
        }),
  });

  test('reads the budgets of [limits] in UTC, and leaves an unset one empty', () => {
    const limits = `${content}\n[limits]\ndaily_usd = 150\nrun_usd = 12.5\n`;
    expect(budgetsOf(limits, undefined)).toEqual({
      zone: 'UTC',
      daily: '150',
      monthly: '',
      perRun: '12.5',
    });
  });

  test('takes today from the daily cap window, else from the day the route summed', () => {
    expect([
      budgetsOf(content, usage(8_420)).spentCents,
      budgetsOf(content, usage(undefined)).spentCents,
    ]).toEqual([8_420, 900]);
  });

  test('reads no budget from another table', () => {
    expect(budgetsOf('[workspace]\ndaily_usd = 9\n', undefined).daily).toBe('');
  });
});

describe('remindersOf', () => {
  const zone = 'Europe/Berlin · UTC+1';

  test('reads [reminders] as written, with the zone quiet hours follow', () => {
    const set = `${content}\n[reminders]\nenabled = true # on\nfirst_after = "30m"\nevery = "2h"\nquiet = "20:00-08:00"\n`;
    expect(remindersOf(set, zone)).toEqual({
      enabled: true,
      firstAfter: '30m',
      every: '2h',
      quiet: '20:00-08:00',
      zone,
    });
  });

  test('shows the defaults edgard applies when a key or the table is not set', () => {
    expect([
      remindersOf(content, zone),
      remindersOf(`${content}\n[reminders]\nevery = "8h"\n`, zone),
    ]).toEqual([
      { enabled: false, firstAfter: '1h', every: '4h', quiet: 'off', zone },
      { enabled: false, firstAfter: '1h', every: '8h', quiet: 'off', zone },
    ]);
  });

  test('reads no reminder setting from another table', () => {
    expect(remindersOf('[workspace]\nenabled = true\nevery = "8h"\n', zone)).toMatchObject({
      enabled: false,
      every: '4h',
    });
  });
});

describe('signInOf', () => {
  type Mount = OutputOf<'extensions'>['mounts'][number];
  const mount = (over: Partial<Mount>): Mount => ({
    mountId: 'google-iap',
    name: 'google-iap',
    version: '1.0.0',
    capabilities: ['authentication'],
    screens: [],
    variables: [],
    status: 'pass',
    ...over,
  });

  test('lists the mounts that sign people in, in mount order, then the local CLI, with the doctor line of one not passing', () => {
    const mounts = [
      mount({ mountId: 'slack', name: 'slack', capabilities: ['notifier'] }),
      mount({}),
      mount({ mountId: 'sso', name: 'oidc', status: 'fail', detail: 'issuer unreachable' }),
    ];
    expect(signInOf(content, mounts).methods).toEqual([
      { name: 'google-iap', source: 'Extension', state: 'pass' },
      {
        name: 'oidc',
        source: 'Extension · mounted as sso',
        state: 'fail',
        detail: 'issuer unreachable',
      },
      {
        name: 'Local CLI',
        source: 'Built in · the edgar command on the machine that runs EDGAR',
        state: 'pass',
      },
    ]);
  });

  test('reads [access] as written, and the defaults edgard applies when it is not set', () => {
    const set = `${content}\n[access]\ndefault_role = "operator"\ninvitation_days = 3 # short\n`;
    expect([signInOf(set, undefined), signInOf(content, undefined)]).toEqual([
      { defaultRole: 'operator', invitationDays: '3' },
      { defaultRole: 'none', invitationDays: '7' },
    ]);
  });

  test('reads no access setting from a grant or another table', () => {
    const grant = '[[access.grants]]\nemail = "ada@acme.dev"\ndefault_role = "admin"\n';
    expect(signInOf(`[workspace]\ninvitation_days = 2\n${grant}`, undefined)).toEqual({
      defaultRole: 'none',
      invitationDays: '7',
    });
  });
});

describe('settingProblemOf', () => {
  test('checks a value with the rule the server uses, and passes a key that has none', () => {
    expect([
      settingProblemOf('workspace.name', 'ACME', content),
      settingProblemOf('workspace.name', '', content),
      settingProblemOf('workspace.name', 'acme', content),
      settingProblemOf('workspace.time_zone', 'ACME', content),
      settingProblemOf('workspace.title', ' ', content),
      settingProblemOf('workspace.title', 'Acme Robotics', content),
    ]).toEqual([
      rule,
      rule,
      undefined,
      undefined,
      'Give workspace.title at least one character.',
      undefined,
    ]);
  });

  test('checks a run budget against the saved daily budget, and any budget as an amount', () => {
    const limits = `${content}\n[limits]\ndaily_usd = 150 # a day\n`;
    expect([
      settingProblemOf('limits.run_usd', '400', limits),
      settingProblemOf('limits.run_usd', '150', limits),
      settingProblemOf('limits.run_usd', '400', content),
      settingProblemOf('limits.daily_usd', '0', limits),
    ]).toEqual([
      "A run's budget can't be more than the daily budget ($150). Lower it, or raise the daily budget first.",
      undefined,
      undefined,
      'Use an amount above $0 and up to $1,000,000, like 150.',
    ]);
  });
});

describe('withGrant', () => {
  test('changes the role of the workspace grant only, whatever the case of the email', () => {
    expect(withGrant(content, 'Ada@Example.com', 'viewer')).toBe(
      content.replace(
        'email = "ada@example.com"\nrole = "admin"',
        'email = "ada@example.com"\nrole = "viewer"',
      ),
    );
  });

  test('adds a workspace grant for a new email, or for one with only a project grant', () => {
    expect([
      withGrant('[workspace]\nname = "acme"', 'new@example.com', 'operator'),
      withGrant(content, 'bo@example.com', 'admin'),
      withGrant('', 'new@example.com', 'viewer'),
    ]).toEqual([
      '[workspace]\nname = "acme"\n\n[[access.grants]]\nemail = "new@example.com"\nrole = "operator"\n',
      `${content.trimEnd()}\n\n[[access.grants]]\nemail = "bo@example.com"\nrole = "admin"\n`,
      '[[access.grants]]\nemail = "new@example.com"\nrole = "viewer"\n',
    ]);
  });

  test('removes someone by setting every grant of theirs to none', () => {
    const both =
      '[[access.grants]]\nemail = "bo@example.com"\nrole = "viewer"\n\n[[access.grants]]\nemail = "bo@example.com"\nrole = "admin"\nproject = "web"\n';
    expect(withGrant(both, 'bo@example.com', 'none')).toBe(
      both.replace('"viewer"', '"none"').replace('"admin"', '"none"'),
    );
  });

  test('quotes an email so it cannot break out of its string', () => {
    expect(withGrant('', 'a"b@example.com', 'viewer')).toBe(
      '[[access.grants]]\nemail = "a\\"b@example.com"\nrole = "viewer"\n',
    );
  });
});

describe('conflictOf', () => {
  test('shows what the other writer saved and what you changed, each against the file you opened', () => {
    const opened = 'name = "acme"\nchannel = "#ops"\n';
    const conflict = conflictOf(
      opened,
      opened.replace('#ops', '#alerts'),
      opened.replace('acme', 'acme-web'),
    );
    expect([
      conflict.file,
      conflict.theirs.diff.lines.filter((line) => line.kind === 'add').map((line) => line.text),
      conflict.yours.diff.lines.filter((line) => line.kind === 'add').map((line) => line.text),
    ]).toEqual(['edgar.toml', ['channel = "#alerts"'], ['name = "acme-web"']]);
  });
});

describe('savedOf', () => {
  test('reads edgar.toml as the server has it now, with its hash', async () => {
    const { client } = routedClient(() => accepted(settings));
    const saved = await savedOf(client);
    const file = settings.files.find((entry) => entry.file === 'edgar.toml');
    expect(saved.ok ? `${saved.value.sha256} ${saved.value.content}` : '').toBe(
      `${file?.sha256 ?? ''} ${file?.content ?? ''}`,
    );
  });

  test('passes on the refusal', async () => {
    const { client } = routedClient(() => refused);
    expect(await savedOf(client)).toMatchObject({ ok: false, error: { code: 'not_permitted' } });
  });
});

describe('changeStateOf', () => {
  const steps = (marks: readonly SaveMark[], doctorNote?: string): SaveStep[] =>
    [
      '1. Check the new value',
      '2. Write edgar.toml',
      '3. Run edgar doctor',
      '4. Reload settings',
    ].map((label, index) => ({
      label,
      mark: marks[index] ?? 'todo',
      ...(index === 2 && doctorNote !== undefined ? { note: doctorNote } : {}),
    }));

  test('shows the save going, then written with the doctor count and the restart', () => {
    const applied: Outcome<OutputOf<'settingsChange'>> = {
      ok: true,
      value: {
        outcome: 'applied',
        report: {
          ok: true,
          checks: [
            { name: 'workspace', status: 'pass', detail: 'loads' },
            { name: 'restart', status: 'warn', detail: 'restart' },
          ],
        },
      },
    };
    expect([changeStateOf(undefined), changeStateOf(applied)]).toEqual([
      { kind: 'saving', steps: steps(['go', 'todo', 'todo', 'todo']) },
      {
        kind: 'saved',
        steps: steps(['done', 'done', 'done', 'done'], '1 of 2 passed, 1 to look at'),
        by: 'by you',
        summary: 'edgar.toml is written. edgard uses it after a restart.',
      },
    ]);
  });

  test('shows a refusal with the server sentence and nothing written', () => {
    const refused: Outcome<OutputOf<'settingsChange'>> = {
      ok: false,
      error: { code: 'config_invalid', message: 'edgar.toml would not load.', fix: 'Fix it.' },
    };
    expect(changeStateOf(refused)).toEqual({
      kind: 'refused',
      steps: steps(['fail', 'skip', 'skip', 'skip']),
      reason: 'edgar.toml would not load. Fix it.',
      doctor: [{ text: 'edgar.toml would not load. Fix it.', tone: 'bad' }],
      fixLabel: 'Open edgar.toml',
    });
  });
});

const credential = (overrides: Partial<CredentialRow> = {}): CredentialRow => ({
  credentialId: '00000000-0000-4000-8000-0000000000c1',
  owner: 'ada@example.com',
  provider: 'anthropic',
  kind: 'api_key',
  hint: '4F2a',
  state: 'active',
  limitedUntil: null,
  lastCheckedAt: '2026-11-28T09:02:00.000Z',
  createdAt: '2026-11-20T09:00:00.000Z',
  ...overrides,
});
const now = new Date('2026-11-28T10:00:00Z');

/** The model providers the credentials route lists, without OpenAI, so a key of a provider no longer mounted is named by its id. */
const providers: OutputOf<'credentialsList'>['providers'] = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    labels: { api_key: 'Anthropic API key', subscription: 'Claude subscription' },
    subscription: 'token',
  },
];

describe('connectionsOf', () => {
  test('keeps the tokens that are not revoked, with when each was made and last used, and the address', () => {
    const token = {
      tokenId: '00000000-0000-4000-8000-0000000000d1',
      name: 'laptop',
      access: 'write',
      createdAt: '2026-11-28T08:00:00.000Z',
      lastUsedAt: '2026-11-28T09:50:00.000Z',
      revokedAt: null,
    } as const;
    const shown = connectionsOf(
      {
        tokens: [
          token,
          { ...token, tokenId: '00000000-0000-4000-8000-0000000000d2', lastUsedAt: null },
          {
            ...token,
            tokenId: '00000000-0000-4000-8000-0000000000d3',
            revokedAt: '2026-11-28T09:55:00.000Z',
          },
        ],
        address: null,
      },
      now,
      'UTC',
    );
    expect(shown).toEqual({
      address: null,
      tokens: [
        { id: token.tokenId, name: 'laptop', access: 'write', created: '08:00', lastUsed: '09:50' },
        {
          id: '00000000-0000-4000-8000-0000000000d2',
          name: 'laptop',
          access: 'write',
          created: '08:00',
        },
      ],
    });
  });
});

describe('keysOf', () => {
  test("keeps only your own keys, even for an Admin, shows clocks in the zone and an API key's last four characters, and leaves a retired key out, and names each by its provider, or by its id when the provider is not mounted", () => {
    const keys = keysOf(
      [
        credential(),
        credential({
          credentialId: '00000000-0000-4000-8000-0000000000c2',
          provider: 'openai',
          kind: 'subscription',
          hint: null,
          state: 'limited',
          limitedUntil: '2026-11-28T16:00:00.000Z',
          lastCheckedAt: null,
        }),
        credential({ credentialId: '00000000-0000-4000-8000-0000000000c3', state: 'retired' }),
        credential({
          credentialId: '00000000-0000-4000-8000-0000000000c4',
          owner: 'Sam@Example.com',
        }),
      ],
      providers,
      'ADA@example.com',
      now,
      'UTC',
    );
    expect(keys).toEqual([
      {
        id: '00000000-0000-4000-8000-0000000000c1',
        provider: 'anthropic',
        providerName: 'Anthropic',
        label: 'Anthropic API key',
        kind: 'api_key',
        state: 'active',
        checked: '09:02',
        hint: '4F2a',
      },
      {
        id: '00000000-0000-4000-8000-0000000000c2',
        provider: 'openai',
        providerName: 'openai',
        label: 'openai subscription',
        kind: 'subscription',
        state: 'limited',
        limitedUntil: '16:00',
      },
    ]);
  });
});

describe('workspaceKeysOf', () => {
  test('shows a key not set, one not tested yet, and the last test with its clocks in the zone', () => {
    const row = {
      variable: 'OPENAI_API_KEY',
      label: 'OpenAI API key',
      provider: 'openai',
      kind: 'api_key',
      set: true,
      check: null,
    } as const;
    const checked = {
      ...row,
      check: {
        state: 'limited',
        limitedUntil: '2026-11-28T16:00:00.000Z',
        checkedAt: '2026-11-28T09:02:00.000Z',
      },
    } as const;
    expect(
      workspaceKeysOf([{ ...row, set: false }, row, checked], providers, now, 'UTC').map((key) => [
        key.state,
        key.checked,
        key.limitedUntil,
      ]),
    ).toEqual([
      ['unset', undefined, undefined],
      ['untested', undefined, undefined],
      ['limited', '09:02', '16:00'],
    ]);
  });
});

describe('testNoteOf', () => {
  test('says a working key works, and reports a limited or refused one as a failure', () => {
    expect([
      testNoteOf(credential(), now, 'UTC'),
      testNoteOf(
        credential({ state: 'limited', limitedUntil: '2026-11-28T16:00:00.000Z' }),
        now,
        'UTC',
      ),
      testNoteOf(credential({ state: 'limited' }), now, 'UTC'),
      testNoteOf(credential({ state: 'broken' }), now, 'UTC'),
    ]).toEqual([
      { text: 'The key works.', failed: false },
      { text: 'The provider limits the key until 16:00.', failed: true },
      { text: 'The provider limits the key for now.', failed: true },
      { text: 'The provider refused the key. Runs do not use it.', failed: true },
    ]);
  });
});

describe('loadSettings', () => {
  const tokensAnswer: OutputOf<'tokensList'> = {
    tokens: [
      {
        tokenId: '00000000-0000-4000-8000-0000000000d1',
        name: 'laptop',
        access: 'read',
        createdAt: '2026-11-29T14:00:00.000Z',
        lastUsedAt: null,
        revokedAt: null,
      },
    ],
    address: 'https://edgar.example.com/mcp',
  };
  const answer =
    (
      settingsAnswer: { body: unknown; status: number },
      keysAnswer: { body: unknown; status: number },
    ) =>
    (path: string) => {
      if (path.startsWith('/v1/workspace/keys')) return accepted({ keys: [] });
      if (path.startsWith('/v1/credentials')) return keysAnswer;
      if (path.startsWith('/v1/tokens')) return accepted(tokensAnswer);
      if (path.startsWith('/v1/settings')) return settingsAnswer;
      return refused;
    };

  test('gives an admin every backed page with only their own keys', async () => {
    const { client } = routedClient(
      answer(
        accepted(settings),
        accepted({
          credentials: [
            credential(),
            credential({
              credentialId: '00000000-0000-4000-8000-0000000000c4',
              owner: 'sam@example.com',
            }),
          ],
          providers,
        }),
      ),
    );
    const load = await loadSettings(client, ada, now, 'UTC', 'UTC');
    expect(load).toMatchObject({
      kind: 'loaded',
      pages: adminPages,
      settings: {
        state: 'loaded',
        result: {
          ok: true,
          value: {
            keys: [{ id: '00000000-0000-4000-8000-0000000000c1', label: 'Anthropic API key' }],
            providers,
            connections: {
              address: 'https://edgar.example.com/mcp',
              tokens: [{ id: '00000000-0000-4000-8000-0000000000d1', name: 'laptop' }],
            },
          },
        },
      },
    });
  });

  test('reads every page of members and checks, so a later page is not left out', async () => {
    const { client } = routedClient((path) => {
      const later = path.includes('cursor=');
      if (path.startsWith('/v1/members')) {
        return accepted(
          later
            ? {
                members: [{ email: 'eve@example.com', role: 'viewer', lastSeenAt: null }],
                count: 4,
                nextCursor: null,
              }
            : { ...members, count: 4, nextCursor: '000001' },
        );
      }
      if (path.startsWith('/v1/doctor')) {
        return accepted(
          later
            ? {
                ...doctor,
                checks: [{ name: 'proxy', status: 'pass', detail: 'ready' }],
                nextCursor: null,
              }
            : doctor,
        );
      }
      return answer(accepted(settings), accepted({ credentials: [], providers }))(path);
    });
    const load = await loadSettings(client, ada, now, 'UTC', 'UTC');
    const data =
      load.kind === 'loaded' && load.settings.state === 'loaded' && load.settings.result.ok
        ? load.settings.result.value
        : undefined;
    expect([
      data?.members.map((member) => member.email),
      data?.general.checks?.map((check) => check.name),
    ]).toEqual([
      ['ada@example.com', 'bo@example.com', 'dee@example.com', 'eve@example.com'],
      ['EDGAR_SOCKET not set', 'unset', 'ready'],
    ]);
  });

  test('reads what runs spent today, in UTC, for Budgets, and hides it when the usage route refuses', async () => {
    const spent = (outcome: Awaited<ReturnType<typeof loadSettings>>) =>
      outcome.kind === 'loaded' && outcome.settings.state === 'loaded' && outcome.settings.result.ok
        ? outcome.settings.result.value.budgets.spentCents
        : 'not loaded';
    const usage = { rows: [], count: 0, totalCents: 1_234, nextCursor: null };
    const { client, asked } = routedClient((path) =>
      path.startsWith('/v1/usage')
        ? accepted(usage)
        : answer(accepted(settings), accepted({ credentials: [], providers }))(path),
    );
    const refusing = routedClient(
      answer(accepted(settings), accepted({ credentials: [], providers })),
    );
    expect([
      spent(await loadSettings(client, ada, now, 'Europe/Berlin', 'UTC')),
      asked.filter((path) => path.startsWith('/v1/usage')),
      spent(await loadSettings(refusing.client, ada, now, 'UTC', 'UTC')),
    ]).toEqual([1_234, [expect.stringContaining('from=2026-11-28&to=2026-11-28')], undefined]);
  });

  test("gives an admin the workspace's keys, and leaves them out when their route refuses", async () => {
    const row = {
      variable: 'OPENAI_API_KEY',
      label: 'OpenAI API key',
      provider: 'openai',
      kind: 'api_key',
      set: false,
      check: null,
    };
    const workspaceOf = async (keysAnswer: { body: unknown; status: number }) => {
      const { client } = routedClient((path) =>
        path.startsWith('/v1/workspace/keys')
          ? keysAnswer
          : answer(accepted(settings), accepted({ credentials: [], providers }))(path),
      );
      const load = await loadSettings(client, ada, now, 'UTC', 'UTC');
      return load.kind === 'loaded' && load.settings.state === 'loaded' && load.settings.result.ok
        ? load.settings.result.value.workspaceKeys
        : 'not loaded';
    };
    expect([await workspaceOf(accepted({ keys: [row] })), await workspaceOf(refused)]).toEqual([
      [
        {
          variable: 'OPENAI_API_KEY',
          label: 'OpenAI API key',
          provider: 'openai',
          providerName: 'openai',
          kind: 'api_key',
          state: 'unset',
        },
      ],
      undefined,
    ]);
  });

  test('leaves the keys out for an admin when the credentials route refuses', async () => {
    const { client } = routedClient(answer(accepted(settings), refused));
    const load = await loadSettings(client, ada, now, 'UTC', 'UTC');
    expect(
      load.kind === 'loaded' && load.settings.state === 'loaded' && load.settings.result.ok
        ? load.settings.result.value.keys
        : 'not loaded',
    ).toBeUndefined();
  });

  test('reads only the keys, notifications and tokens of a member who is not an admin, asking for nothing else', async () => {
    const { client, asked } = routedClient(
      answer(accepted(settings), accepted({ credentials: [credential()], providers })),
    );
    const load = await loadSettings(client, { ...ada, role: 'operator' }, now, 'UTC', 'UTC');
    expect([load, asked]).toMatchObject([
      {
        kind: 'loaded',
        pages: memberPages,
        settings: {
          state: 'loaded',
          result: {
            ok: true,
            value: {
              profile: { ...ada, role: 'operator' },
              keys: [{ id: '00000000-0000-4000-8000-0000000000c1' }],
              providers,
            },
          },
        },
      },
      ['/v1/credentials', '/v1/account/notifications', '/v1/tokens'],
    ]);
  });

  test('gives everyone their notifications, and leaves them out when their route refuses', async () => {
    const chatOnly = { chat: true, email: false };
    const shown: NotificationsData = {
      chat: { linked: true, handle: 'ada' },
      chatService: 'Slack',
      email: 'ada@example.com',
      when: {
        waiting: chatOnly,
        finished: chatOnly,
        failed: { chat: true, email: true },
        keyRefused: { chat: false, email: true },
        dailySummary: { chat: false, email: false },
      },
      reviewLevel: 'review_only',
    };
    const notificationsOf = async (
      role: 'admin' | 'viewer',
      notificationsAnswer: { body: unknown; status: number },
    ) => {
      const { client } = routedClient((path) =>
        path.startsWith('/v1/account/notifications')
          ? notificationsAnswer
          : answer(accepted(settings), accepted({ credentials: [], providers }))(path),
      );
      const load = await loadSettings(client, { ...ada, role }, now, 'UTC', 'UTC');
      return load.kind === 'loaded' && load.settings.state === 'loaded' && load.settings.result.ok
        ? load.settings.result.value.notifications
        : 'not loaded';
    };
    expect([
      await notificationsOf('admin', accepted(shown)),
      await notificationsOf('viewer', accepted(shown)),
      await notificationsOf('admin', refused),
      await notificationsOf('viewer', refused),
    ]).toEqual([shown, shown, undefined, undefined]);
  });

  test('refuses the page for a viewer when their keys do not load', async () => {
    const { client } = routedClient(answer(accepted(settings), refused));
    const load = await loadSettings(client, { ...ada, role: 'viewer' }, now, 'UTC', 'UTC');
    expect(load.kind === 'refused' ? load.refusal.code : load.kind).toBe('not_permitted');
  });

  test('gives an admin the settings route refuses only their own keys', async () => {
    const { client } = routedClient(
      answer(refused, accepted({ credentials: [credential()], providers })),
    );
    const load = await loadSettings(client, ada, now, 'UTC', 'UTC');
    expect(load).toMatchObject({
      kind: 'loaded',
      pages: memberPages,
      saved: undefined,
      settings: {
        state: 'loaded',
        result: {
          ok: true,
          value: { keys: [{ id: '00000000-0000-4000-8000-0000000000c1' }], providers },
        },
      },
    });
  });

  test('refuses the page when both the settings and the credentials routes refuse', async () => {
    const { client } = routedClient(answer(refused, refused));
    const load = await loadSettings(client, ada, now, 'UTC', 'UTC');
    expect(load.kind === 'refused' ? load.refusal.code : load.kind).toBe('not_permitted');
  });
});

describe('invitationsOf', () => {
  const now = new Date('2026-12-01T12:00:00Z');
  const row = {
    email: 'new@example.com',
    role: 'viewer',
    invitedBy: 'ada@example.com',
    createdAt: '2026-12-01T10:00:00.000Z',
    expiresAt: '2026-12-04T10:00:00.000Z',
    state: 'pending',
  } as const;
  const granted = [
    {
      email: 'new@example.com',
      role: 'operator',
      left: 'Not signed in yet',
      addedBy: 'edgar.toml',
    },
    { email: 'cy@example.com', role: 'operator', left: 'Not signed in yet', addedBy: 'edgar.toml' },
  ] as const;

  test('lists sent invitations with the days left, then the grants of emails not invited', () => {
    const late = { ...row, email: 'late@example.com', invitedBy: null, state: 'expired' } as const;
    const answer = { invitations: [row, late], count: 2, nextCursor: null };
    expect(invitationsOf(answer, granted, now)).toEqual([
      { email: 'new@example.com', role: 'viewer', left: '3 days left', addedBy: 'ada@example.com' },
      { email: 'late@example.com', role: 'viewer', left: 'Expired', addedBy: 'Command line' },
      granted[1],
    ]);
  });
});
