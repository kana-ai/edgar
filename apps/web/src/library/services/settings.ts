import { nameRule, WorkspaceName } from '@edgar/configuration/names';
import type { Client, Outcome, OutputOf, Refusal } from '@edgar/contracts';
import type { CodeProblem } from '@edgar/ui/field';
import type {
  ChangeState,
  DoctorCheck,
  Invite,
  Limit,
  Member,
  ModelKey,
  PauseData,
  Remote,
  Role,
  SaveMark,
  SettingsConflict,
  SettingsData,
  SettingsFile,
} from '@edgar/ui/screens';
import { diffLines } from '@edgar/ui/screens';
import { clockOf, dayOf, startedOf } from '#web/library/rules/format';
import { refusalStateOf, remoteOf, sentenceOf, valueOf } from '#web/library/rules/outcome';

/** One page of a list as a route answers it: its rows, and the cursor of the page after it, null on the last page. */
export type ListPage<Row> = { readonly rows: readonly Row[]; readonly nextCursor: string | null };

/** Where a list stands after its first page: the cursor of the next page, and how many rows the whole list holds. */
export type PageMark = { readonly nextCursor: string | null; readonly count: number };

/** One member as the members route answers it. */
export type MemberRow = OutputOf<'members'>['members'][number];

/** One check as the doctor route answers it. */
type CheckRow = OutputOf<'doctor'>['checks'][number];

/** The settings pages the API backs; the rest of the kit's pages have no route behind them yet. */
export type ShownPage = 'general' | 'members' | 'keys' | 'pause' | 'files';

/** The pages one person may open, in the nav's order; the first opens when the address names none of them. */
export type ShownPages = readonly [ShownPage, ...ShownPage[]];

/** An admin's pages; the kit hides the rest. */
export const adminPages = [
  'general',
  'members',
  'keys',
  'pause',
  'files',
] as const satisfies ShownPages;

/** Anyone else's pages: their own model keys, since the settings route is for admins. */
export const memberPages = ['keys'] as const satisfies ShownPages;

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
      readonly members: PageMark;
      readonly checks: PageMark;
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
 * Reads one quoted string of a TOML table, line by line.
 * shortcut: inline tables, dotted keys and multi-line strings are not read; parse with a TOML library when edgar.toml uses them.
 * @param text The TOML text.
 * @param table The table, such as workspace.
 * @param key The key in it.
 * @returns The value, or undefined when it is not written as a plain line.
 */
function tomlString(text: string, table: string, key: string): string | undefined {
  let current = '';
  for (const line of text.split('\n')) {
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (header !== null) current = header[1]?.trim() ?? '';
    const entry = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`).exec(line);
    if (current === table && entry !== null) return entry[1];
  }
  return undefined;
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
 * Builds a limit the kit needs for a page this build does not show.
 * @param key The edgar.toml key the kit names.
 * @param label The row label.
 * @returns A limit of nothing.
 */
function emptyLimit(key: string, label: string): Limit {
  return { key, label, help: '', limitCents: 0, spentCents: 0, spentLabel: '', share: false };
}

/**
 * Says how much of a list is shown.
 * @param shown The rows shown.
 * @param count The rows of the whole list.
 * @param noun What the rows are, in the plural.
 * @returns "50 of 120 members".
 */
export function pageNote(shown: number, count: number, noun: string): string {
  return `${shown} of ${count} ${noun}`;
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
export function checkRowsOf(checks: readonly CheckRow[]): readonly DoctorCheck[] {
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
 * Maps a page of members with the grants of edgar.toml, for a page loaded after the first.
 * @param rows The members of the page.
 * @param email The signed-in email.
 * @param content edgar.toml as saved.
 * @returns The rows.
 */
export function memberRowsOf(
  rows: readonly MemberRow[],
  email: string,
  content: string,
): readonly Member[] {
  return membersOf(rows, email, grantsIn(content.split('\n')));
}

/**
 * Lists the members by email with the workspace role edgar.toml now gives them, else the role edgard runs with; a member with only project grants shows as a viewer, and one whose grant is none is left out, as removed.
 * @param rows The members of a page.
 * @param email The signed-in email.
 * @param grants The grants of edgar.toml.
 * @returns The rows.
 */
function membersOf(
  rows: readonly MemberRow[],
  email: string,
  grants: readonly Grant[],
): readonly Member[] {
  return rows.flatMap((member) => {
    const own = grants.find((grant) => grant.project === undefined && grant.email === member.email);
    const role = standingOf(own?.role) ?? member.role;
    if (own !== undefined && role === 'none') return [];
    return [
      {
        id: member.email,
        name: member.email.split('@')[0] ?? member.email,
        email: member.email,
        role: role === 'none' ? 'viewer' : role,
        lastActive: member.lastSeenAt === null ? 'Not recorded' : member.lastSeenAt.slice(0, 10),
        addedBy: 'edgar.toml',
        you: member.email === email,
        removal: {
          what: `${member.email} loses access once edgard restarts.`,
          after:
            'Their grant stays in edgar.toml with the role none, so the default role does not reach them.',
        },
      },
    ];
  });
}

/**
 * Lists the workspace grants of edgar.toml for emails that have not signed in yet, as open invites.
 * shortcut: only the first page of members is known here, so a grant of a member on a later page also reads as an invite; ask the server for the grants without a member when workspaces outgrow one page.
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
const settingRules = new Map<string, typeof WorkspaceName>([['workspace.name', WorkspaceName]]);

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
 * @returns The rule the value breaks as a sentence, or undefined when it passes or the key has no rule.
 */
export function settingProblemOf(key: string, value: string): string | undefined {
  const issue = settingRules.get(key)?.safeParse(value).error?.issues[0];
  return issue === undefined ? undefined : sentenceOfRule(issue.message);
}

/**
 * Lists the two configuration files the Files page shows: edgar.toml to edit, and edgar.config.ts to read, or a plain line when the root holds none.
 * shortcut: edgar.config.ts shows as plain text, since the code editor knows no TypeScript; colour it when the editor learns it.
 * @param settings The settings route's answer.
 * @returns The files, edgar.toml first.
 */
function filesOf(settings: OutputOf<'settings'>): readonly SettingsFile[] {
  const [toml, code] = ['edgar.toml', 'edgar.config.ts'].map((name) =>
    settings.files.find((entry) => entry.file === name),
  );
  const name = 'edgar.config.ts';
  return [
    { name: 'edgar.toml', language: 'toml', saved: toml?.content ?? '' },
    code === undefined
      ? {
          name,
          language: 'plain',
          saved: '',
          absent: true,
          note: `${name} is not in the workspace root.`,
        }
      : {
          name,
          language: 'plain',
          saved: code.content,
          note: `${name} is code, so it is changed on the server, then edgard restarts.`,
        },
  ];
}

/**
 * Maps the settings route and the members onto the Settings screen; model keys are added apart, by keysOf.
 * shortcut: budgets and reminders have no route, so their data is empty and the kit does not list those pages; time zone, working hours and the server version are in no route, so General hides them.
 * @param settings The settings route's answer.
 * @param members The first page of members, when it loaded.
 * @param email The signed-in email.
 * @param doctor The first page of the doctor's checks, when it loaded.
 * @returns What the Settings screen shows.
 */
export function settingsOf(
  settings: OutputOf<'settings'>,
  members: OutputOf<'members'> | undefined,
  email: string,
  doctor: OutputOf<'doctor'> | undefined,
): SettingsData {
  const file = settings.files.find((entry) => entry.file === 'edgar.toml');
  const content = file?.content ?? '';
  const grants = grantsIn(content.split('\n'));
  return {
    lastChanged: 'edgar.toml',
    general: {
      name: tomlString(content, 'workspace', 'name') ?? '',
      nameRule: sentenceOfRule(nameRule),
      lastCheck: checkSummary(settings.report.checks),
      lastCheckFailed: !settings.report.ok,
      lastCheckWarned: settings.report.checks.some((check) => check.status === 'warn'),
      ...(doctor === undefined ? {} : { checks: checkRowsOf(doctor.checks) }),
    },
    budgets: {
      daily: emptyLimit('budgets.daily', 'Daily'),
      monthly: emptyLimit('budgets.monthly', 'Monthly'),
      perRun: emptyLimit('budgets.per_run', 'Per run'),
      warnAt: '',
      warnOptions: [],
      parked: [],
    },
    reminders: {
      slackChannel: '',
      email: false,
      after: '',
      afterOptions: [],
      outsideHours: '',
      example: '',
    },
    members: membersOf(members?.members ?? [], email, grants),
    invites: invitesOf(members, grants),
    pause: { running: 0, lately: [] },
    files: filesOf(settings),
    filesWritten: file === undefined ? '' : `sha256 ${file.sha256.slice(0, 12)}`,
  };
}

/**
 * Maps the pause route onto the Pause page: the open pause with who, when, why and how many new runs wait, the runs that carry on, and the last pauses.
 * @param pause The pause route's answer.
 * @param zone The zone clocks are shown in.
 * @returns What the Pause page shows.
 */
export function pauseOf(pause: OutputOf<'pause'>, zone: string): PauseData {
  const when = (instant: string) => `${dayOf(new Date(instant), zone)} ${clockOf(instant, zone)}`;
  return {
    ...(pause.paused === null
      ? {}
      : {
          paused: {
            by: pause.paused.by,
            at: when(pause.paused.at),
            reason: pause.paused.reason,
            waiting: pause.waiting,
          },
        }),
    running: pause.running,
    lately: pause.lately.map((entry) => ({
      title: `Paused by ${entry.by}`,
      note:
        entry.resumedBy === null ? entry.reason : `${entry.reason} · resumed by ${entry.resumedBy}`,
      when: when(entry.at),
    })),
  };
}

/**
 * Reads where a list stands from its first page.
 * @param page The first page's answer.
 * @returns Its next cursor and count, or the end of an empty list when it failed.
 */
function markOf(page: Outcome<PageMark>): PageMark {
  return page.ok
    ? { nextCursor: page.value.nextCursor, count: page.value.count }
    : { nextCursor: null, count: 0 };
}

/**
 * Maps the stored credentials onto Model keys, never their values; a retired one is left out.
 * @param rows The credentials route's rows.
 * @param email The signed-in email, to mark your own keys.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The keys.
 */
export function keysOf(
  rows: readonly CredentialRow[],
  email: string,
  now: Date,
  zone: string,
): readonly ModelKey[] {
  return rows.flatMap((row) =>
    row.state === 'retired'
      ? []
      : [
          {
            id: row.credentialId,
            provider: row.provider,
            kind: row.kind,
            owner: row.owner,
            mine: row.owner.toLowerCase() === email.toLowerCase(),
            lent: row.lent,
            state: row.state,
            ...(row.limitedUntil === null
              ? {}
              : { limitedUntil: startedOf(row.limitedUntil, now, zone) }),
            ...(row.lastCheckedAt === null
              ? {}
              : { checked: startedOf(row.lastCheckedAt, now, zone) }),
          },
        ],
  );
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

/** A list that loaded nothing past its first page. */
const noMore: PageMark = { nextCursor: null, count: 0 };

/**
 * Builds Settings for someone the settings route refuses: only their own model keys.
 * @param keys Their keys.
 * @param email The signed-in email.
 * @returns The screen's data with Model keys as the one page.
 */
function keysOnly(keys: readonly ModelKey[], email: string): SettingsLoad {
  const nothing: OutputOf<'settings'> = { files: [], report: { ok: true, checks: [] } };
  const value = { ...settingsOf(nothing, undefined, email, undefined), keys };
  return {
    kind: 'loaded',
    settings: { state: 'loaded', result: { ok: true, value } },
    saved: undefined,
    members: noMore,
    checks: noMore,
    pages: memberPages,
  };
}

/**
 * Reads the settings, the first page of members, the first page of the doctor's checks and the model keys for the Settings screen; the settings route is for admins, so anyone else gets only their keys, or the refusal when those fail too.
 * @param client The client for this request.
 * @param email The signed-in email.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The screen's data, the saved file, where each list stands and the pages to list, or the refusal that denies the page.
 */
export async function loadSettings(
  client: Client,
  email: string,
  now: Date,
  zone: string,
): Promise<SettingsLoad> {
  const [settings, members, doctor, credentials, pause] = await Promise.all([
    client.call('settings', {}),
    client.call('members', { limit: 20 }),
    client.call('doctor', { limit: 20 }),
    client.call('credentialsList', {}),
    client.call('pause', {}),
  ]);
  const keys = credentials.ok ? keysOf(credentials.value.credentials, email, now, zone) : undefined;
  if (!settings.ok && refusalStateOf(settings.error) === 'denied') {
    return keys === undefined
      ? { kind: 'refused', refusal: settings.error }
      : keysOnly(keys, email);
  }
  const file = settings.ok
    ? settings.value.files.find((entry) => entry.file === 'edgar.toml')
    : undefined;
  return {
    kind: 'loaded',
    settings: remoteOf(
      settings.ok
        ? {
            ok: true,
            value: {
              ...settingsOf(settings.value, valueOf(members), email, valueOf(doctor)),
              keys,
              ...(pause.ok ? { pause: pauseOf(pause.value, zone) } : {}),
            },
          }
        : settings,
    ),
    saved: file === undefined ? undefined : { content: file.content, sha256: file.sha256 },
    members: markOf(members),
    checks: markOf(doctor),
    pages: adminPages,
  };
}

/**
 * Finds the first line a draft changes, where a problem the check found is shown.
 * shortcut: the check names the key, not the line, so the problem sits on the first changed line; carry line numbers in the wire report when it does.
 * @param saved The text on disk.
 * @param draft The text being edited.
 * @returns The 1-based line, or 1 when nothing differs.
 */
export function firstChangedLine(saved: string, draft: string): number {
  const [before, after] = [saved.split('\n'), draft.split('\n')];
  const index = after.findIndex((line, at) => line !== before[at]);
  return index === -1 ? 1 : index + 1;
}

/**
 * Turns a preview into the problem the editor underlines.
 * @param saved The text on disk.
 * @param draft The text being edited.
 * @param preview The preview's answer.
 * @returns The first failing check or the refusal on the first changed line, or undefined when the draft passes.
 */
export function problemOf(
  saved: string,
  draft: string,
  preview: Outcome<OutputOf<'settingsPreview'>>,
): CodeProblem | undefined {
  const line = firstChangedLine(saved, draft);
  if (!preview.ok) return { line, message: sentenceOf(preview.error) };
  const failing = preview.value.report.checks.find((check) => check.status === 'fail');
  return failing === undefined ? undefined : { line, message: failing.detail };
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
