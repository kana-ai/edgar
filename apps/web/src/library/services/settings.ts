import { WorkspaceName, WorkspaceTitle } from '@edgar/configuration/names';
import type { Client, Outcome, OutputOf, Refusal } from '@edgar/contracts';
import type {
  BudgetsData,
  ChangeState,
  ConnectionsData,
  DoctorCheck,
  FilesData,
  Invite,
  Member,
  ModelKey,
  NotificationsData,
  PauseData,
  ProfileData,
  RemindersData,
  Remote,
  Role,
  SaveMark,
  SettingsConflict,
  SettingsData,
  SignInData,
  SignInMethod,
  WorkspaceKey,
} from '@edgar/ui/screens';
import { BUDGET_KEYS, budgetProblemOf, diffLines, REMINDER_KEYS } from '@edgar/ui/screens';
import { clockOf, dayOf, startedOf, zoneLabelOf } from '#web/library/rules/format';
import { everyPage } from '#web/library/api/pages';
import { everyExtension } from '#web/library/services/integrations';
import { auditInputOf, auditOf, firstAudit, peopleOf } from '#web/library/services/audit';
import { refusalStateOf, remoteOf, sentenceOf, valueOf } from '#web/library/rules/outcome';

/** One member as the members route answers it. */
type MemberRow = OutputOf<'members'>['members'][number];

/** One check as the doctor route answers it. */
type CheckRow = OutputOf<'doctor'>['checks'][number];

/** The settings pages the API or this browser backs; the rest of the kit's pages have no route behind them yet. */
export type ShownPage =
  | 'profile'
  | 'preferences'
  | 'notifications'
  | 'general'
  | 'members'
  | 'signin'
  | 'models'
  | 'budgets'
  | 'reminders'
  | 'keys'
  | 'connections'
  | 'pause'
  | 'files'
  | 'audit';

/** The pages one person may open, in the nav's order; the first opens when the address names none of them. */
export type ShownPages = readonly [ShownPage, ...ShownPage[]];

/** An admin's pages; the kit hides the rest. */
export const adminPages = [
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
] as const satisfies ShownPages;

/** Anyone else's pages: their own profile, preferences, notifications, model keys and connections, since the settings route is for admins. */
export const memberPages = [
  'profile',
  'preferences',
  'notifications',
  'keys',
  'connections',
] as const satisfies ShownPages;

/** One stored credential as the credentials route answers it. */
type CredentialRow = OutputOf<'credentialsList'>['credentials'][number];

/** A role a grant gives, or none, which takes every role away. */
type Standing = Role | 'none';

/** One `[[access.grants]]` block of edgar.toml as written: its keys, and the line of its role. */
type Grant = {
  email: string;
  role: string | undefined;
  project: string | undefined;
  roleLine: number | undefined;
};

const standings = ['admin', 'operator', 'viewer', 'none'] as const satisfies readonly Standing[];
const grantHeader = /^\s*\[\[\s*access\.grants\s*\]\]\s*(#.*)?$/;
const tableHeader = /^\s*\[/;

/** edgar.toml as edgard read it: the text a change starts from and the hash it names. */
export type SavedSettings = { readonly content: string; readonly sha256: string };

/** Settings for an admin, or the refusal for anyone else. */
export type SettingsLoad =
  | { readonly kind: 'refused'; readonly refusal: Refusal }
  | {
      readonly kind: 'loaded';
      readonly settings: Remote<SettingsData, 'unavailable'>;
      readonly saved: SavedSettings | undefined;
      readonly pages: ShownPages;
    };

/**
 * Reads the settings page from the address.
 * @param value The `page` query value.
 * @param pages The pages this person may open.
 * @returns The page when they may open it, else their first page.
 */
export function pageOf(value: string | undefined, pages: ShownPages): ShownPage {
  return pages.find((page) => page === value) ?? pages[0];
}

/**
 * Finds the workspace page the address asks for that this person may not open, so the screen says so instead of quietly showing another.
 * @param value The page the address names.
 * @param pages The pages this person may open.
 * @returns The page only an admin opens, or undefined.
 */
export function deniedOf(value: string | undefined, pages: ShownPages): ShownPage | undefined {
  const page = adminPages.find((admin) => admin === value);
  return page === undefined || pages.includes(page) ? undefined : page;
}

/**
 * Names the admin to ask, from the first page of members, which every member may read.
 * @param client The client for this request.
 * @returns The first admin's name, or "an Admin" when none is listed or the members don't load.
 */
export async function adminOf(client: Client): Promise<string> {
  const members = await client.call('members', { limit: 200 });
  const admin = members.ok
    ? members.value.members.find((member) => member.role === 'admin')
    : undefined;
  return admin === undefined ? 'an Admin' : nameOf(admin.email);
}

/** A quoted TOML string, its text captured. */
const quoted = '"([^"]*)"';

/** A plain TOML number of dollars, such as 150 or 12.5, captured. */
const dollars = '(\\d+(?:\\.\\d+)?)\\s*(?:#.*)?$';

/**
 * Reads one value of a TOML table, line by line.
 * shortcut: inline tables, dotted keys, multi-line strings and numbers written as 1_000 or 1e3 are not read; parse with a TOML library when edgar.toml uses them.
 * @param text The TOML text.
 * @param table The table, such as workspace.
 * @param key The key in it.
 * @param shape The value's pattern, with the part to read captured.
 * @returns The value, or undefined when it is not written as a plain line.
 */
function tomlValue(text: string, table: string, key: string, shape: string): string | undefined {
  let current = '';
  for (const line of text.split('\n')) {
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (header !== null) current = header[1]?.trim() ?? '';
    const entry = new RegExp(`^\\s*${key}\\s*=\\s*${shape}`).exec(line);
    if (current === table && entry !== null) return entry[1];
  }
  return undefined;
}

/** The sign-in every deployment has: the edgar command on the machine itself. */
const localSignIn: SignInMethod = {
  name: 'Local CLI',
  source: 'Built in · the edgar command on the machine that runs EDGAR',
  state: 'pass',
};

/**
 * Maps `[access]` of edgar.toml and the mounts that sign people in onto the Sign-in page, with the defaults edgard applies to a key that is not set: no joining without an invitation, and invitations that last 7 days.
 * @param content The text of edgar.toml.
 * @param mounts The mounted extensions in mount order, when they loaded.
 * @returns What the Sign-in page shows.
 */
export function signInOf(
  content: string,
  mounts: OutputOf<'extensions'>['mounts'] | undefined,
): SignInData {
  const methods = mounts
    ?.filter((mount) => mount.capabilities.includes('authentication'))
    .map((mount): SignInMethod => ({
      name: mount.name,
      source:
        mount.mountId === mount.name ? 'Extension' : `Extension · mounted as ${mount.mountId}`,
      state: mount.status,
      ...(mount.status === 'pass' || mount.detail === undefined ? {} : { detail: mount.detail }),
    }));
  return {
    ...(methods === undefined ? {} : { methods: [...methods, localSignIn] }),
    defaultRole: tomlValue(content, 'access', 'default_role', quoted) ?? 'none',
    invitationDays: tomlValue(content, 'access', 'invitation_days', '(\\d+)\\s*(?:#.*)?$') ?? '7',
  };
}

/**
 * Reads a budget of `[limits]` in edgar.toml from its Settings key.
 * @param text The TOML text.
 * @param key The key, such as limits.daily_usd.
 * @returns The dollars as written, or "" when none is set.
 */
function budgetIn(text: string, key: string): string {
  return tomlValue(text, 'limits', key.slice('limits.'.length), dollars) ?? '';
}

/**
 * Reads one quoted string of a TOML line.
 * @param line The line.
 * @param key The key.
 * @returns The value, or undefined when the line does not set the key to a plain string.
 */
function stringOn(line: string, key: string): string | undefined {
  return new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`).exec(line)?.[1];
}

/**
 * Reads the `[[access.grants]]` blocks of edgar.toml, line by line.
 * shortcut: grants written inline as `grants = [...]` are not read; Settings then adds blocks the server refuses, so read them with a TOML library when edgar.toml uses them.
 * @param lines The lines of edgar.toml.
 * @returns The grants in file order.
 */
function grantsIn(lines: readonly string[]): readonly Grant[] {
  const grants: Grant[] = [];
  let current: Grant | undefined;
  lines.forEach((line, index) => {
    if (tableHeader.test(line)) {
      current = grantHeader.test(line)
        ? { email: '', role: undefined, project: undefined, roleLine: undefined }
        : undefined;
      if (current !== undefined) grants.push(current);
      return;
    }
    if (current === undefined) return;
    current.email = stringOn(line, 'email')?.toLowerCase() ?? current.email;
    current.project = stringOn(line, 'project') ?? current.project;
    const role = stringOn(line, 'role');
    if (role !== undefined) [current.role, current.roleLine] = [role, index];
  });
  return grants;
}

/**
 * Reads a grant's role as Settings knows it.
 * @param role The role as written.
 * @returns The standing, or undefined for anything else.
 */
function standingOf(role: string | undefined): Standing | undefined {
  return standings.find((standing) => standing === role);
}

/**
 * Gives an email a workspace role in edgar.toml, or takes every grant of theirs away with none; the rest of the file is kept as written.
 * shortcut: a grant block without a role line is not edited; the schema requires one, so a file that loads always has it.
 * @param content edgar.toml as saved.
 * @param email The email, in any case.
 * @param role The workspace role, or none to remove them.
 * @returns The new text.
 */
export function withGrant(content: string, email: string, role: Standing): string {
  const lines = content.split('\n');
  const wanted = email.toLowerCase();
  const own = grantsIn(lines).filter(
    (grant) => grant.email === wanted && (role === 'none' || grant.project === undefined),
  );
  const roleLines = new Set(own.map((grant) => grant.roleLine));
  const edited = lines.map((line, index) => (roleLines.has(index) ? `role = "${role}"` : line));
  if (own.some((grant) => grant.project === undefined)) return edited.join('\n');
  const body = edited.join('\n').trimEnd();
  const block = `[[access.grants]]\nemail = ${JSON.stringify(wanted)}\nrole = "${role}"\n`;
  return body === '' ? block : `${body}\n\n${block}`;
}

/**
 * Says how the doctor's checks went, counting the skipped ones apart.
 * @param checks The checks.
 * @returns "9 of 10 passed, 1 skipped", or without the skipped part when none were.
 */
function checkSummary(checks: readonly { readonly status: string }[]): string {
  const passed = checks.filter((check) => check.status === 'pass').length;
  const warned = checks.filter((check) => check.status === 'warn').length;
  const skipped = checks.filter((check) => check.status === 'skip').length;
  return [
    `${passed} of ${checks.length} passed`,
    ...(warned === 0 ? [] : [`${warned} to look at`]),
    ...(skipped === 0 ? [] : [`${skipped} skipped`]),
  ].join(', ');
}

/**
 * Maps the budgets of edgar.toml and today's spend onto the Budgets page; the engine counts the day in UTC, so the page says its times use UTC.
 * shortcut: the day is always UTC; show the workspace's zone once the engine counts the day in it.
 * @param content edgar.toml as saved.
 * @param usage The usage route's answer for today, when it loaded.
 * @returns What the Budgets page shows.
 */
export function budgetsOf(content: string, usage: OutputOf<'usage'> | undefined): BudgetsData {
  return {
    zone: 'UTC',
    daily: budgetIn(content, BUDGET_KEYS.daily),
    monthly: budgetIn(content, BUDGET_KEYS.monthly),
    perRun: budgetIn(content, BUDGET_KEYS.perRun),
    ...(usage === undefined
      ? {}
      : { spentCents: usage.limits?.daily.spentCents ?? usage.totalCents }),
  };
}

/**
 * Reads one setting of `[reminders]` in edgar.toml from its Settings key.
 * @param text The TOML text.
 * @param key The key, such as reminders.every.
 * @param shape The value's pattern, with the part to read captured.
 * @returns The value as written, or undefined when it is not set.
 */
function reminderIn(text: string, key: string, shape: string): string | undefined {
  return tomlValue(text, 'reminders', key.slice('reminders.'.length), shape);
}

/**
 * Maps `[reminders]` of edgar.toml onto the Reminders page, with the defaults edgard applies to a key that is not set: off, a first reminder after 1h, then every 4h, and no quiet hours.
 * @param content edgar.toml as saved.
 * @param zone The workspace's zone with its offset, which quiet hours follow.
 * @returns What the Reminders page shows.
 */
export function remindersOf(content: string, zone: string): RemindersData {
  return {
    enabled: reminderIn(content, REMINDER_KEYS.enabled, '(true|false)\\s*(?:#.*)?$') === 'true',
    firstAfter: reminderIn(content, REMINDER_KEYS.firstAfter, quoted) ?? '1h',
    every: reminderIn(content, REMINDER_KEYS.every, quoted) ?? '4h',
    quiet: reminderIn(content, REMINDER_KEYS.quiet, quoted) ?? 'off',
    zone,
  };
}

const checkStates = {
  pass: 'ok',
  skip: 'skip',
  warn: 'wait',
  fail: 'bad',
} as const satisfies Record<CheckRow['status'], DoctorCheck['state']>;

/**
 * Maps the doctor's checks to General's check list, each said once in its own sentence, a failing or warning one with its fix.
 * @param checks The checks of a page.
 * @returns The rows.
 */
function checkRowsOf(checks: readonly CheckRow[]): readonly DoctorCheck[] {
  return checks.map((check) => ({
    name: check.detail,
    state: checkStates[check.status],
    group: check.name,
    ...((check.status === 'fail' || check.status === 'warn') && check.fix !== undefined
      ? { output: { error: check.fix } }
      : {}),
  }));
}

/**
 * Names a member by their email's local part, until members have display names.
 * @param email The email.
 * @returns "ada" for ada@example.com.
 */
const nameOf = (email: string): string => email.split('@')[0] ?? email;

/**
 * Lists the members by email with the workspace role they hold now; a member with only project grants shows as a viewer.
 * @param rows The members of a page.
 * @param email The signed-in email.
 * @returns The rows.
 */
function membersOf(rows: readonly MemberRow[], email: string): readonly Member[] {
  return rows.map((member) => ({
    id: member.email,
    name: nameOf(member.email),
    email: member.email,
    role: member.role === 'none' ? 'viewer' : member.role,
    lastActive: member.lastSeenAt === null ? 'Not recorded' : member.lastSeenAt.slice(0, 10),
    addedBy: 'edgar.toml',
    you: member.email === email,
    removal: {
      what: `${member.email} loses access at their next request.`,
      after: 'The model keys they stored are retired; runs they started keep going.',
    },
  }));
}

/**
 * Lists the workspace grants of edgar.toml for emails that have not signed in yet, as open invites.
 * @param members The members, when they loaded.
 * @param grants The grants of edgar.toml.
 * @returns The invites.
 */
function invitesOf(
  members: OutputOf<'members'> | undefined,
  grants: readonly Grant[],
): readonly Invite[] {
  const known = new Set((members?.members ?? []).map((member) => member.email));
  return grants.flatMap((grant) => {
    const role = standingOf(grant.role);
    if (grant.project !== undefined || role === undefined || role === 'none') return [];
    if (known.has(grant.email)) return [];
    return [{ email: grant.email, role, left: 'Not signed in yet', addedBy: 'edgar.toml' }];
  });
}

/** The settings whose value follows a rule of the workspace schema, the same rule the server checks on save. */
const settingRules = new Map<string, typeof WorkspaceName | typeof WorkspaceTitle>([
  ['workspace.name', WorkspaceName],
  ['workspace.title', WorkspaceTitle],
]);

/**
 * Writes a rule as the schema words it as a sentence.
 * @param rule The rule, such as "use lowercase letters".
 * @returns "Use lowercase letters."
 */
function sentenceOfRule(rule: string): string {
  return `${rule.charAt(0).toUpperCase()}${rule.slice(1)}.`;
}

/**
 * Checks a setting as typed with the rule the server checks on save, so Settings can say what is wrong before saving.
 * @param key The edgar.toml key, such as workspace.name.
 * @param value The value as typed.
 * @param content edgar.toml as saved, which a run's budget is checked against.
 * @returns The rule the value breaks as a sentence, or undefined when it passes or the key has no rule.
 */
export function settingProblemOf(key: string, value: string, content: string): string | undefined {
  const issue = settingRules.get(key)?.safeParse(value).error?.issues[0];
  if (issue !== undefined) return sentenceOfRule(issue.message);
  return budgetProblemOf(key, value, budgetIn(content, BUDGET_KEYS.daily));
}

/**
 * Lists what the Files page shows: edgar.config.ts and edgar.toml as the root holds them, each left out when it holds none, and the declared variables by name.
 * @param settings The settings route's answer.
 * @returns The files.
 */
function filesOf(settings: OutputOf<'settings'>): FilesData {
  const textOf = (name: string) => settings.files.find((entry) => entry.file === name)?.content;
  return {
    config: textOf('edgar.config.ts'),
    toml: textOf('edgar.toml'),
    variables: settings.variables,
  };
}

/**
 * Maps the settings route, the members and today's spend onto the Settings screen; model keys are added apart, by keysOf.
 * shortcut: working hours and sign-in are in no route, so General hides them.
 * @param settings The settings route's answer.
 * @param members Every member, when they loaded.
 * @param profile The signed-in person.
 * @param doctor Every check of the doctor, when they loaded.
 * @param workspaceZone The zone the web server is set to, EDGAR_TIME_ZONE, with its offset.
 * @param usage Today's usage, when it loaded.
 * @returns What the Settings screen shows.
 */
export function settingsOf(
  settings: OutputOf<'settings'>,
  members: OutputOf<'members'> | undefined,
  profile: ProfileData,
  doctor: OutputOf<'doctor'> | undefined,
  workspaceZone: string,
  usage?: OutputOf<'usage'>,
): SettingsData {
  const file = settings.files.find((entry) => entry.file === 'edgar.toml');
  const content = file?.content ?? '';
  const grants = grantsIn(content.split('\n'));
  const workspace = tomlValue(content, 'workspace', 'name', quoted) ?? '';
  const title = tomlValue(content, 'workspace', 'title', quoted);
  const shown = title ?? workspace;
  return {
    profile: shown === '' ? profile : { ...profile, workspace: shown },
    lastChanged: 'edgar.toml',
    general: {
      name: workspace,
      ...(title === undefined ? {} : { title }),
      publicAddress: settings.deployment.publicAddress ?? null,
      timeZone: workspaceZone,
      version: settings.deployment.release,
      lastCheck: checkSummary(settings.report.checks),
      lastCheckFailed: !settings.report.ok,
      lastCheckWarned: settings.report.checks.some((check) => check.status === 'warn'),
      ...(doctor === undefined ? {} : { checks: checkRowsOf(doctor.checks) }),
    },
    budgets: budgetsOf(content, usage),
    reminders: remindersOf(content, workspaceZone),
    signIn: signInOf(content, undefined),
    members: membersOf(members?.members ?? [], profile.email),
    invites: invitesOf(members, grants),
    pause: {},
    files: filesOf(settings),
  };
}

/**
 * Maps the pause route onto the Pause page: who paused, when, why and how many new runs wait.
 * @param pause The pause route's answer.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns What the Pause page shows.
 */
export function pauseOf(pause: OutputOf<'pause'>, now: Date, zone: string): PauseData {
  if (pause.paused === null) return {};
  const { by, at, reason } = pause.paused;
  const day = dayOf(new Date(at), zone);
  const clock = clockOf(at, zone);
  return {
    paused: {
      by,
      at: day === dayOf(now, zone) ? clock : `${day} ${clock}`,
      reason,
      waiting: pause.waiting,
    },
  };
}

/**
 * Picks the reason a pause sends: the typed one, or a plain stand-in, since the server needs one.
 * shortcut: the pause route refuses an empty reason, so an untyped one is sent as "No reason given"; send none once the route takes an optional reason.
 * @param typed The reason as typed, trimmed.
 * @returns The reason to send.
 */
export function pauseReasonOf(typed: string): string {
  return typed === '' ? 'No reason given' : typed;
}

/**
 * Reads every member, a page after another, so Members pages them in place and knows each grant's member.
 * @param client The client for this request.
 * @returns Every member as one answer, or the refusal.
 */
async function everyMember(client: Client): Promise<Outcome<OutputOf<'members'>>> {
  const pages = await everyPage(async (cursor) =>
    client.call('members', { limit: 200, ...(cursor === undefined ? {} : { cursor }) }),
  );
  if (!pages.ok) return pages;
  const [first] = pages.value;
  return {
    ok: true,
    value: { ...first, members: pages.value.flatMap((page) => page.members), nextCursor: null },
  };
}

/**
 * Reads every invitation still waiting, a page after another.
 * @param client The client for this request.
 * @returns Every invitation as one answer, or the refusal.
 */
async function everyInvitation(client: Client): Promise<Outcome<OutputOf<'invitations'>>> {
  const pages = await everyPage(async (cursor) =>
    client.call('invitations', { limit: 200, ...(cursor === undefined ? {} : { cursor }) }),
  );
  if (!pages.ok) return pages;
  const [first] = pages.value;
  return {
    ok: true,
    value: {
      ...first,
      invitations: pages.value.flatMap((page) => page.invitations),
      nextCursor: null,
    },
  };
}

/**
 * Lists the invitations an Admin sent ahead of the edgar.toml grants of people who have not signed in, each email once.
 * @param invitations The waiting invitations, when they loaded.
 * @param granted The invites edgar.toml grants make.
 * @param now The moment the page is drawn.
 * @returns The invites.
 */
export function invitationsOf(
  invitations: OutputOf<'invitations'> | undefined,
  granted: readonly Invite[],
  now: Date,
): readonly Invite[] {
  const rows = invitations?.invitations ?? [];
  const sent = new Set(rows.map((row) => row.email));
  return [
    ...rows.map((row) => {
      const days = Math.ceil((Date.parse(row.expiresAt) - now.getTime()) / 86_400_000);
      const left =
        row.state === 'expired' || days <= 0
          ? 'Expired'
          : `${days} ${days === 1 ? 'day' : 'days'} left`;
      return { email: row.email, role: row.role, left, addedBy: row.invitedBy ?? 'Command line' };
    }),
    ...granted.filter((invite) => !sent.has(invite.email)),
  ];
}

/**
 * Runs the doctor and reads every one of its checks, a page after another.
 * @param client The client for this request.
 * @returns Every check as one answer, or the refusal.
 */
async function everyCheck(client: Client): Promise<Outcome<OutputOf<'doctor'>>> {
  const pages = await everyPage(async (cursor) =>
    client.call('doctor', { limit: 200, ...(cursor === undefined ? {} : { cursor }) }),
  );
  if (!pages.ok) return pages;
  const [first] = pages.value;
  return {
    ok: true,
    value: { ...first, checks: pages.value.flatMap((page) => page.checks), nextCursor: null },
  };
}

/** A model provider as the credentials route answers it. */
type ProviderRow = OutputOf<'credentialsList'>['providers'][number];

/**
 * Names a key by its provider, as the provider declares itself; a provider the list does not hold, such as one no longer mounted, is named by its id.
 * @param providers The providers the credentials route lists.
 * @param provider The key's provider id.
 * @param kind The key's kind.
 * @returns The provider's name and what its key of that kind is called.
 */
function namesOf(
  providers: readonly ProviderRow[],
  provider: string,
  kind: CredentialRow['kind'],
): { readonly providerName: string; readonly label: string } {
  const found = providers.find((entry) => entry.id === provider);
  if (found === undefined)
    return { providerName: provider, label: `${provider} ${kindLabels[kind]}` };
  return { providerName: found.name, label: found.labels[kind] };
}

/** What a key of each kind is called when its provider is not listed. */
const kindLabels = {
  api_key: 'API key',
  subscription: 'subscription',
} as const satisfies Record<CredentialRow['kind'], string>;

/**
 * Maps your own stored credentials onto Model keys, never their values. A key is personal, so an Admin's list holds only their own too; a retired one is left out.
 * @param rows The credentials route's rows.
 * @param providers The model providers the credentials route lists.
 * @param email The signed-in email, whose keys are kept.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The keys.
 */
export function keysOf(
  rows: readonly CredentialRow[],
  providers: readonly ProviderRow[],
  email: string,
  now: Date,
  zone: string,
): readonly ModelKey[] {
  return rows.flatMap((row) =>
    row.state === 'retired' || row.owner.toLowerCase() !== email.toLowerCase()
      ? []
      : [
          {
            id: row.credentialId,
            provider: row.provider,
            ...namesOf(providers, row.provider, row.kind),
            kind: row.kind,
            state: row.state,
            ...(row.limitedUntil === null
              ? {}
              : { limitedUntil: startedOf(row.limitedUntil, now, zone) }),
            ...(row.lastCheckedAt === null
              ? {}
              : { checked: startedOf(row.lastCheckedAt, now, zone) }),
            ...(row.hint === null ? {} : { hint: row.hint }),
          },
        ],
  );
}

/**
 * Maps your personal access tokens onto Connections, never their text; a revoked one is left out, since it never works again.
 * @param listed The tokens route's answer.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The tokens and the address of /mcp.
 */
export function connectionsOf(
  listed: OutputOf<'tokensList'>,
  now: Date,
  zone: string,
): ConnectionsData {
  return {
    address: listed.address,
    tokens: listed.tokens.flatMap((token) =>
      token.revokedAt !== null
        ? []
        : [
            {
              id: token.tokenId,
              name: token.name,
              access: token.access,
              created: startedOf(token.createdAt, now, zone),
              ...(token.lastUsedAt === null
                ? {}
                : { lastUsed: startedOf(token.lastUsedAt, now, zone) }),
            },
          ],
    ),
  };
}

/** One workspace key as the workspace keys route answers it. */
type WorkspaceKeyRow = OutputOf<'workspaceKeys'>['keys'][number];

/**
 * Maps the workspace's model keys onto Model access: not set, not tested yet, or what the last test found, never a value.
 * @param rows The workspace keys route's rows.
 * @param providers The model providers the credentials route lists.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The keys.
 */
export function workspaceKeysOf(
  rows: readonly WorkspaceKeyRow[],
  providers: readonly ProviderRow[],
  now: Date,
  zone: string,
): readonly WorkspaceKey[] {
  return rows.map(({ variable, label, provider, kind, set, check }): WorkspaceKey => {
    const { providerName } = namesOf(providers, provider, kind);
    const key = { variable, label, provider, providerName, kind };
    if (!set) return { ...key, state: 'unset' };
    if (check === null) return { ...key, state: 'untested' };
    return {
      ...key,
      state: check.state,
      checked: startedOf(check.checkedAt, now, zone),
      ...(check.limitedUntil === null
        ? {}
        : { limitedUntil: startedOf(check.limitedUntil, now, zone) }),
    };
  });
}

/**
 * Says what a key's check found, for the toast after Test.
 * @param credential The credential the check route answered.
 * @param now The moment of the answer.
 * @param zone The zone clocks are shown in.
 * @returns The sentence, and whether it reports a failure.
 */
export function testNoteOf(
  credential: CredentialRow,
  now: Date,
  zone: string,
): { readonly text: string; readonly failed: boolean } {
  switch (credential.state) {
    case 'active':
      return { text: 'The key works.', failed: false };
    case 'limited':
      return {
        text:
          credential.limitedUntil === null
            ? 'The provider limits the key for now.'
            : `The provider limits the key until ${startedOf(credential.limitedUntil, now, zone)}.`,
        failed: true,
      };
    case 'broken':
    case 'retired':
      return { text: 'The provider refused the key. Runs do not use it.', failed: true };
    default:
      credential.state satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Builds Settings for someone the settings route refuses: only their profile, preferences, notifications, model keys and connections.
 * @param loaded Their keys, the model providers a key may be stored for, and their access tokens.
 * @param profile The signed-in person.
 * @param notifications Their notifications route's answer.
 * @returns The screen's data with their own pages.
 */
function keysOnly(
  loaded: Pick<SettingsData, 'keys' | 'providers' | 'connections'>,
  profile: ProfileData,
  notifications: Outcome<NotificationsData>,
): SettingsLoad {
  const nothing: OutputOf<'settings'> = {
    deployment: { release: '' },
    files: [],
    variables: [],
    report: { ok: true, checks: [] },
  };
  const value = {
    ...settingsOf(nothing, undefined, profile, undefined, ''),
    ...loaded,
    notifications: valueOf(notifications),
  };
  return {
    kind: 'loaded',
    settings: { state: 'loaded', result: { ok: true, value } },
    saved: undefined,
    pages: memberPages,
  };
}

/**
 * Reads the settings, every member and waiting invitation, every check of the doctor, your model keys and the workspace's, your access tokens, the pause, today's spend and the first page of the audit log for the Settings screen; the settings route is for admins, so anyone else reads only their keys, or gets the refusal when those fail.
 * @param client The client for this request.
 * @param profile The signed-in person, with their workspace role.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @param workspaceZone The zone the web server is set to, shown on General.
 * @returns The screen's data, the saved file, where each list stands and the pages to list, or the refusal that denies the page.
 */
export async function loadSettings(
  client: Client,
  profile: ProfileData,
  now: Date,
  zone: string,
  workspaceZone: string,
): Promise<SettingsLoad> {
  const { email } = profile;
  if (profile.role !== 'admin') {
    const [own, notifications, tokens] = await Promise.all([
      client.call('credentialsList', {}),
      client.call('accountNotifications', {}),
      client.call('tokensList', {}),
    ]);
    return own.ok
      ? keysOnly(
          {
            keys: keysOf(own.value.credentials, own.value.providers, email, now, zone),
            providers: own.value.providers,
            connections: tokens.ok ? connectionsOf(tokens.value, now, zone) : undefined,
          },
          profile,
          notifications,
        )
      : { kind: 'refused', refusal: own.error };
  }
  const today = now.toISOString().slice(0, 10);
  const [
    settings,
    members,
    invitations,
    doctor,
    credentials,
    pause,
    usage,
    workspaceKeys,
    notifications,
    extensions,
    audit,
    tokens,
  ] = await Promise.all([
    client.call('settings', {}),
    everyMember(client),
    everyInvitation(client),
    everyCheck(client),
    client.call('credentialsList', {}),
    client.call('pause', {}),
    client.call('usage', { from: today, to: today, by: 'day', limit: 1 }),
    client.call('workspaceKeys', {}),
    client.call('accountNotifications', {}),
    everyExtension(client),
    client.call('audit', auditInputOf(firstAudit, now)),
    client.call('tokensList', {}),
  ]);
  const connections = tokens.ok ? connectionsOf(tokens.value, now, zone) : undefined;
  const { keys, providers } = credentials.ok
    ? {
        keys: keysOf(credentials.value.credentials, credentials.value.providers, email, now, zone),
        providers: credentials.value.providers,
      }
    : { keys: undefined, providers: undefined };
  if (!settings.ok && refusalStateOf(settings.error) === 'denied') {
    return keys === undefined
      ? { kind: 'refused', refusal: settings.error }
      : keysOnly({ keys, providers, connections }, profile, notifications);
  }
  const file = settings.ok
    ? settings.value.files.find((entry) => entry.file === 'edgar.toml')
    : undefined;
  const shown = (read: OutputOf<'settings'>): SettingsData => {
    const data = settingsOf(
      read,
      valueOf(members),
      profile,
      valueOf(doctor),
      zoneLabelOf(workspaceZone, now),
      valueOf(usage),
    );
    const signIn = signInOf(file?.content ?? '', valueOf(extensions)?.mounts);
    return {
      ...data,
      general: {
        ...data.general,
        ...(signIn.methods === undefined
          ? {}
          : { signIn: signIn.methods.map((method) => method.name).join(', ') }),
      },
      signIn,
      invites: invitationsOf(valueOf(invitations), data.invites, now),
      keys,
      providers,
      connections,
      notifications: valueOf(notifications),
      workspaceKeys: workspaceKeys.ok
        ? workspaceKeysOf(workspaceKeys.value.keys, providers ?? [], now, zone)
        : undefined,
      ...(pause.ok ? { pause: pauseOf(pause.value, now, zone) } : {}),
      audit: audit.ok
        ? auditOf(audit.value, firstAudit, peopleOf(data.members), now, zone)
        : undefined,
    };
  };
  return {
    kind: 'loaded',
    settings: remoteOf(settings.ok ? { ok: true, value: shown(settings.value) } : settings),
    saved: file === undefined ? undefined : { content: file.content, sha256: file.sha256 },
    pages: adminPages,
  };
}

const stepLabels = [
  '1. Check the new value',
  '2. Write edgar.toml',
  '3. Run edgar doctor',
  '4. Reload settings',
] as const;

/**
 * Builds the four save steps with their marks.
 * @param marks One mark per step.
 * @param doctorNote The note beside the doctor step.
 * @returns The steps.
 */
function stepsOf(marks: readonly [SaveMark, SaveMark, SaveMark, SaveMark], doctorNote?: string) {
  return stepLabels.map((label, index) => ({
    label,
    mark: marks[index] ?? 'todo',
    ...(index === 2 && doctorNote !== undefined ? { note: doctorNote } : {}),
  }));
}

/**
 * Turns a save's answer into where the change panel stands.
 * @param outcome The apply action's answer, or undefined while it runs.
 * @returns Saving, saved with the doctor's count, or refused with the server's sentence.
 */
export function changeStateOf(
  outcome: Outcome<OutputOf<'settingsChange'>> | undefined,
): ChangeState {
  if (outcome === undefined)
    return { kind: 'saving', steps: stepsOf(['go', 'todo', 'todo', 'todo']) };
  if (!outcome.ok) {
    const reason = sentenceOf(outcome.error);
    return {
      kind: 'refused',
      steps: stepsOf(['fail', 'skip', 'skip', 'skip']),
      reason,
      doctor: [{ text: reason, tone: 'bad' }],
      fixLabel: 'Open edgar.toml',
    };
  }
  const { checks, ok } = outcome.value.report;
  return {
    kind: 'saved',
    steps: stepsOf(['done', 'done', ok ? 'done' : 'fail', 'done'], checkSummary(checks)),
    by: 'by you',
    summary:
      outcome.value.outcome === 'restarting'
        ? 'edgar.toml is written, and edgard is restarting to use it.'
        : 'edgar.toml is written. edgard uses it after a restart.',
  };
}

/**
 * Reads edgar.toml as the server has it now, for a save refused because someone changed it first.
 * @param client The client for this request.
 * @returns The text and its hash, or the refusal; a server with no edgar.toml is not found.
 */
export async function savedOf(client: Client): Promise<Outcome<SavedSettings>> {
  const settings = await client.call('settings', {});
  if (!settings.ok) return settings;
  const file = settings.value.files.find((entry) => entry.file === 'edgar.toml');
  return file === undefined
    ? {
        ok: false,
        error: {
          code: 'not_found',
          message: 'edgar.toml is not on the server.',
          fix: 'Run edgar init.',
        },
      }
    : { ok: true, value: { content: file.content, sha256: file.sha256 } };
}

/**
 * Shows a save refused as stale: what the other writer saved and what you changed, each against the file you opened.
 * @param opened The text the change was made from.
 * @param theirs The text on the server now.
 * @param yours The text you tried to save.
 * @returns The conflict dialog's data.
 */
export function conflictOf(opened: string, theirs: string, yours: string): SettingsConflict {
  return {
    file: 'edgar.toml',
    description:
      'Someone saved edgar.toml after you opened it. Pick one; the other is dropped. Either way the check runs before anything is written.',
    theirs: { diff: diffLines(opened, theirs), note: 'Saved on the server now' },
    yours: { diff: diffLines(opened, yours), note: 'Your change here' },
  };
}
