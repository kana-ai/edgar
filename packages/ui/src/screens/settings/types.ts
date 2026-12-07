import type { SelectOption } from '#ui/field/index';
import type { Theme } from '#ui/navigation/index';
import type { DoctorCheck } from '#ui/screens/integrations/types';

export type SettingsPage =
  | 'profile'
  | 'preferences'
  | 'notifications'
  | 'general'
  | 'members'
  | 'signin'
  | 'models'
  | 'budgets'
  | 'keys'
  | 'connections'
  | 'reminders'
  | 'pause'
  | 'files'
  | 'audit';

/** General's rows; a row whose value is left out has no source and is hidden. */
export type GeneralData = {
  /** The workspace's slug, `workspace.name`: it names the workspace in edgar.toml and the CLI. */
  readonly name: string;
  /** The name people read, `workspace.title`; the slug stands in when it is unset. */
  readonly title?: string | undefined;
  /** The address EDGAR's links start with, from EDGAR_PUBLIC_URL; null when the deployment sets none. */
  readonly publicAddress?: string | null | undefined;
  /** The sign-in methods the extensions add, in order: "Google IAP, local CLI". */
  readonly signIn?: string | undefined;
  /** The zone clocks follow unless a member picks their own: "Europe/Berlin · UTC+1". */
  readonly timeZone?: string | undefined;
  /** Values as edgar.toml writes them; the options carry what people read. */
  readonly workingHours?: string | undefined;
  readonly hours?: readonly SelectOption[] | undefined;
  readonly version?: string | undefined;
  /** "11 of 11 passed · 10:02". */
  readonly lastCheck: string;
  /** A check of the last run failed. */
  readonly lastCheckFailed?: boolean | undefined;
  /** A check of the last run has something to look at. */
  readonly lastCheckWarned?: boolean | undefined;
  /** The doctor's checks shown so far, a page at a time. */
  readonly checks?: readonly DoctorCheck[] | undefined;
};

/** The workspace's spending limits as edgar.toml writes them, in dollars such as "150", "" when none is set, and what runs spent today. */
export type BudgetsData = {
  /** The zone midnight is counted in: "UTC". */
  readonly zone: string;
  readonly daily: string;
  readonly monthly: string;
  readonly perRun: string;
  /** What every run spent since midnight, in cents; left out when it did not load, and Today is hidden. */
  readonly spentCents?: number | undefined;
};

/** The workspace's reminders for runs that wait on a person, as edgar.toml writes them. */
export type RemindersData = {
  readonly enabled: boolean;
  /** How long a run waits before its first reminder: "1h". */
  readonly firstAfter: string;
  /** How long between the reminders after it: "4h". */
  readonly every: string;
  /** The hours with no reminders, "20:00-08:00", or "off". */
  readonly quiet: string;
  /** The zone quiet hours follow, with its offset: "Europe/Berlin · UTC+1". */
  readonly zone: string;
};

export type Role = 'admin' | 'operator' | 'viewer';

/** Who you are in the workspace, as your sign-in and your grant say. */
export type ProfileData = {
  readonly email: string;
  /** The name you gave yourself; left out until you set one. */
  readonly name?: string | undefined;
  /** The workspace's name, for "Leave Acme Robotics"; left out when unknown. */
  readonly workspace?: string | undefined;
  readonly role: Role;
  /** How the workspace signs people in, such as Google for a domain; left out when nothing signs them in. */
  readonly signIn?: { readonly method: string; readonly domain: string } | undefined;
};

/** Your own display choices, kept in this browser; each list's values are what the app stores. */
export type PreferencesData = {
  readonly theme: Theme;
  readonly timeZone: string;
  readonly timeZones: readonly SelectOption[];
  readonly startPage: string;
  readonly startPages: readonly SelectOption[];
};

/** Where EDGAR can tell you something. */
export type NotifyChannel = 'chat' | 'email';

/** What EDGAR can tell you about. */
export type NotifyEvent = 'waiting' | 'finished' | 'keyRefused' | 'dailySummary';

/** How much EDGAR may do on a pull request you wrote before it asks you. */
export type ReviewLevel = 'just_fix_it' | 'ask_blockers' | 'ask_everything' | 'review_only';

/** Where EDGAR tells you things, which events go to each place, and your review level. */
export type NotificationsData = {
  /** Your chat account, once linked: the name the chat service shows for you, "Sam Ortiz". */
  readonly chat: { readonly linked: true; readonly handle: string } | { readonly linked: false };
  /** The chat service the chat extension names, "Slack"; null when no chat extension is mounted. */
  readonly chatService: string | null;
  /** The address from your sign-in. */
  readonly email: string;
  readonly when: Readonly<Record<NotifyEvent, Readonly<Record<NotifyChannel, boolean>>>>;
  /** The review level you picked; null when you picked none and the default, Just fix it, applies. */
  readonly reviewLevel: ReviewLevel | null;
};

export type Member = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly lastActive: string;
  readonly addedBy: string;
  readonly you?: boolean | undefined;
  /** What removing them does, as the server words it, and the closing line. */
  readonly removal?: { readonly what: string; readonly after: string } | undefined;
};

export type Invite = {
  readonly email: string;
  readonly role: Role;
  /** "6 days left". */
  readonly left: string;
  readonly addedBy: string;
};

/** A model provider a key may be stored for: its id, its name, what its API key and subscription are called, and whether a subscription is one token, which Settings takes, or a login file, which only the command line takes. */
export type KeyProvider = {
  readonly id: string;
  readonly name: string;
  readonly labels: { readonly api_key: string; readonly subscription: string };
  readonly subscription: 'token' | 'login';
};

/** A subscription token, or a plain API key. */
export type KeyKind = 'subscription' | 'api_key';

/** A stored model key as the server lists it, never its value. */
export type ModelKey = {
  readonly id: string;
  readonly provider: string;
  /** "Anthropic". */
  readonly providerName: string;
  /** "Claude subscription". */
  readonly label: string;
  readonly kind: KeyKind;
  readonly state: 'active' | 'limited' | 'broken';
  /** When a limited key works again: "16:00", "Tue". */
  readonly limitedUntil?: string | undefined;
  /** When it was last checked: "10:02", "Yesterday". */
  readonly checked?: string | undefined;
  /** An API key's last four characters: "4F2a". */
  readonly hint?: string | undefined;
};

/** A model key of the workspace, read from .env when EDGAR starts, as the server lists it: never its value. */
export type WorkspaceKey = {
  /** The variable it is read from: "CLAUDE_CODE_OAUTH_TOKEN". */
  readonly variable: string;
  /** "Claude subscription". */
  readonly label: string;
  readonly provider: string;
  /** "Anthropic". */
  readonly providerName: string;
  readonly kind: KeyKind;
  /** Unset when .env does not set it, untested until someone tests it, else what the last test found. */
  readonly state: 'unset' | 'untested' | ModelKey['state'];
  /** When it was last tested: "10:02", "Yesterday". */
  readonly checked?: string | undefined;
  /** When a limited key works again: "16:00", "Tue". */
  readonly limitedUntil?: string | undefined;
};

/** A key to add; its value goes to the server once and is never shown again. */
export type NewModelKey = {
  readonly provider: string;
  readonly kind: KeyKind;
  readonly value: string;
};

/** Whether a personal access token only reads, capping your roles at Viewer, or acts with your real roles. */
export type TokenAccess = 'read' | 'write';

/** One of your personal access tokens as the server lists it, never its text. */
export type AccessToken = {
  readonly id: string;
  readonly name: string;
  readonly access: TokenAccess;
  /** When it was made: "10:02", "Yesterday". */
  readonly created: string;
  /** When it was last used, to the minute; left out until it is used. */
  readonly lastUsed?: string | undefined;
};

/** Your tokens and connected apps that are not revoked, and the address of `/mcp` that MCP clients connect to; null when the deployment sets no public address. */
export type ConnectionsData = {
  readonly tokens: readonly AccessToken[];
  readonly address: string | null;
};

/** A token to make: its name and what it may do. */
export type NewToken = { readonly name: string; readonly access: TokenAccess };

/** A token just made, with its text shown this once, or why it was refused. */
export type MadeToken = { ok: true; token: string } | { ok: false; message: string };

/** Whether new work is paused, and if so who paused it, when, why and how many runs wait. */
export type PauseData = {
  readonly paused?:
    | {
        readonly by: string;
        readonly at: string;
        readonly reason: string;
        readonly waiting: number;
      }
    | undefined;
};

/** A variable the configuration declares, by name, and whether the deployment set it; never its value. */
export type SettingsVariable = { readonly name: string; readonly set: boolean };

/** The files this deployment reads at start, to read only; a file the deployment does not hold is left out. */
export type FilesData = {
  readonly config?: string | undefined;
  readonly toml?: string | undefined;
  /** The variables .env can set, by name. */
  readonly variables?: readonly SettingsVariable[] | undefined;
};

/** One way people prove who they are, in the order sign-in tries them. */
export type SignInMethod = {
  readonly name: string;
  /** Where it comes from: "Extension google-iap", "Built in · the edgar command on the machine that runs EDGAR". */
  readonly source: string;
  /** How the doctor last found it. */
  readonly state: 'pass' | 'warn' | 'fail';
  /** The doctor's line when it is not passing. */
  readonly detail?: string | undefined;
};

/** The Sign-in page: the methods, and who may join. */
export type SignInData = {
  /** Left out when the extensions did not load. */
  readonly methods?: readonly SignInMethod[] | undefined;
  /** `access.default_role`: the role someone sign-in admits gets without an invitation; none keeps them out. */
  readonly defaultRole: string;
  /** `access.invitation_days`, as edgar.toml writes it. */
  readonly invitationDays: string;
};

/** What an audit entry changed: a setting, a member, an invitation or a workspace key. */
export type AuditKind = 'setting' | 'member' | 'invitation' | 'key';

/** How far back the audit log reaches: the last day, 7 days, 30 days or 90 days. */
export type AuditSince = 'day' | 'week' | 'month' | 'quarter';

/** The filters and page of the audit log; a filter left out keeps every entry. */
export type AuditQuery = {
  /** The member whose changes are kept, by the value of their option in `people`. */
  readonly person?: string | undefined;
  readonly kind?: AuditKind | undefined;
  readonly since?: AuditSince | undefined;
  /** The page on screen, from 1. */
  readonly page: number;
  /** How many entries a page shows. */
  readonly size: number;
};

/** One change in the audit log, as people read it. */
export type AuditRow = {
  readonly id: string;
  /** "Today 14:02", "Nov 28 17:02". */
  readonly when: string;
  /** "Ada Park", "edgar CLI". */
  readonly who: string;
  /** The change as a plain sentence: "Changed the per-run budget". */
  readonly change: string;
  /** A muted second line: "limits.run_usd · 25 → 40". */
  readonly line?: string | undefined;
  /** Left out for a change of a kind the log does not know. */
  readonly kind?: AuditKind | undefined;
  /** What the open row shows: what changed, then labelled lines such as before, after and from. */
  readonly detail: {
    readonly key: string;
    readonly lines: readonly (readonly [label: string, text: string])[];
  };
};

/** A page of the audit log with the filters that made it, how many changes they keep, and the people the Person filter offers. */
export type AuditData = {
  readonly rows: readonly AuditRow[];
  readonly count: number;
  readonly query: AuditQuery;
  readonly people: readonly SelectOption[];
};

export type SettingsData = {
  readonly profile: ProfileData;
  /** "edgar.toml · last changed by Sam Ortiz, 2h ago". */
  readonly lastChanged: string;
  /** A row just saved says so in place of its help. */
  readonly justChanged?: { readonly key: string; readonly note: string } | undefined;
  readonly general: GeneralData;
  readonly budgets: BudgetsData;
  readonly reminders: RemindersData;
  readonly signIn: SignInData;
  readonly members: readonly Member[];
  readonly invites: readonly Invite[];
  /** Model keys; left out when they did not load. */
  readonly keys?: readonly ModelKey[] | undefined;
  /** The model providers a key may be stored for; left out when the keys did not load. */
  readonly providers?: readonly KeyProvider[] | undefined;
  /** Your personal access tokens for `/mcp`; left out when they did not load. */
  readonly connections?: ConnectionsData | undefined;
  /** The workspace's model keys; left out when they did not load. */
  readonly workspaceKeys?: readonly WorkspaceKey[] | undefined;
  readonly pause: PauseData;
  /** Your notification choices; left out when they did not load. */
  readonly notifications?: NotificationsData | undefined;
  readonly files: FilesData;
  /** The audit log's page on screen; left out when it did not load. */
  readonly audit?: AuditData | undefined;
};
