import type { Remote } from '#ui/screens/frame/index';
import type { SelectOption } from '#ui/field/index';
import type {
  Invite,
  KeyProvider,
  Member,
  PauseData,
  Role,
  SettingsData,
  SettingsPage,
} from './types';

/** The addresses in a typed list, split on commas, spaces or new lines. */
export const emailsIn = (text: string): readonly string[] =>
  text.split(/[\s,;]+/).filter((part) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(part));

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "4 members · 1 invite". */
export const membersMeta = (members: readonly Member[], invites: readonly Invite[]): string =>
  invites.length === 0
    ? plural(members.length, 'member', 'members')
    : `${plural(members.length, 'member', 'members')} · ${plural(invites.length, 'invite', 'invites')}`;

/** "Paused by Ada Park at 14:20. 3 runs are waiting to start." */
export const pauseNote = (paused: NonNullable<PauseData['paused']>): string =>
  `Paused by ${paused.by} at ${paused.at}. ${plural(paused.waiting, 'run is', 'runs are')} waiting to start.`;

/** "184 changes". */
export const changesOf = (count: number): string =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'change' : 'changes'}`;

export const countRole = (members: readonly Member[], role: Role): number =>
  members.filter((member) => member.role === role).length;

/** Members whose name or email holds the query, ignoring case. */
export const matchMembers = (members: readonly Member[], query: string): readonly Member[] => {
  const q = query.trim().toLowerCase();
  if (q === '') return members;
  return members.filter(
    (member) => member.name.toLowerCase().includes(q) || member.email.toLowerCase().includes(q),
  );
};

/** A whole-dollar amount as people read it: "3000" → "3,000"; anything else as typed. */
export const dollarsShown = (value: string): string =>
  /^\d+$/.test(value) ? Number(value).toLocaleString('en-US') : value;

/** What a typed amount writes: the digits, without the thousands commas. */
export const dollarsWritten = (typed: string): string => typed.replaceAll(',', '').trim();

/** The edgar.toml key each budget writes. */
export const BUDGET_KEYS = {
  daily: 'limits.daily_usd',
  monthly: 'limits.monthly_usd',
  perRun: 'limits.run_usd',
} as const;

const BUDGET_KEY_SET: ReadonlySet<string> = new Set(Object.values(BUDGET_KEYS));

/** An amount of dollars as edgar.toml writes it: "150", "12.5". */
const DOLLARS = /^\d+(\.\d+)?$/;

/** The largest budget edgar.toml takes, in dollars. */
const MOST_DOLLARS = 1_000_000;

/** What is wrong with a budget as typed, by the rules the server checks on save: an amount above $0 up to $1,000,000, and a run's budget no more than the daily one. Undefined when it passes, or for a key that is not a budget. */
export const budgetProblemOf = (key: string, typed: string, daily: string): string | undefined => {
  if (!BUDGET_KEY_SET.has(key)) return undefined;
  const value = dollarsWritten(typed);
  const amount = Number(value);
  if (!DOLLARS.test(value) || amount <= 0 || amount > MOST_DOLLARS)
    return 'Use an amount above $0 and up to $1,000,000, like 150.';
  if (key === BUDGET_KEYS.perRun && DOLLARS.test(daily) && amount > Number(daily))
    return `A run's budget can't be more than the daily budget ($${dollarsShown(daily)}). Lower it, or raise the daily budget first.`;
  return undefined;
};

/** Today's spend against the daily budget: "56% of $150", or "No daily budget" when none is set. */
export const spentShare = (spentCents: number, daily: string): string =>
  DOLLARS.test(daily) && Number(daily) > 0
    ? `${Math.round(spentCents / Number(daily))}% of $${dollarsShown(daily)}`
    : 'No daily budget';

/** The edgar.toml key each reminder setting writes. */
export const REMINDER_KEYS = {
  enabled: 'reminders.enabled',
  firstAfter: 'reminders.first_after',
  every: 'reminders.every',
  quiet: 'reminders.quiet',
} as const;

/** The waits offered before the first reminder, as edgar.toml writes them. */
export const FIRST_AFTER_TIMES = ['15m', '30m', '1h', '2h', '4h', '8h'] as const;

/** The waits offered between the reminders after it. */
export const EVERY_TIMES = ['1h', '2h', '4h', '8h', '24h'] as const;

/** The quiet hours offered, "off" for none. */
export const QUIET_HOURS = ['off', '18:00-09:00', '20:00-08:00', '22:00-07:00'] as const;

/** A wait as people read it: "30m" → "30 minutes", "1h" → "1 hour"; anything else as written. */
export const waitLabel = (value: string): string => {
  const match = /^(\d+)([mh])$/.exec(value);
  if (match === null) return value;
  const minutes = match[2] === 'm';
  return plural(Number(match[1]), minutes ? 'minute' : 'hour', minutes ? 'minutes' : 'hours');
};

/** Quiet hours as people read them: "20:00-08:00" → "20:00 to 08:00", "off" → "None". */
export const quietLabel = (value: string): string =>
  value === 'off' ? 'None' : value.replace('-', ' to ');

/** The options of a reminder setting, with the saved value added when edgar.toml holds one the list does not offer. */
export const reminderOptions = (
  values: readonly string[],
  saved: string,
  label: (value: string) => string,
): readonly SelectOption[] =>
  (values.includes(saved) ? values : [...values, saved]).map((value) => ({
    value,
    label: label(value),
  }));

/**
 * Lists the kinds a provider takes in Settings: an API key, and a subscription as one token or as the login file its sign-in writes.
 * @param provider The provider, when one is chosen.
 * @returns The kind options.
 */
export const kindsFor = (provider: KeyProvider | undefined): readonly SelectOption[] => [
  { value: 'api_key', label: 'API key', description: 'From the provider console' },
  {
    value: 'subscription',
    label: 'Subscription',
    description:
      provider === undefined
        ? 'A subscription token'
        : `${provider.labels.subscription} ${provider.subscription === 'login' ? 'file' : 'token'}`,
    disabled: provider === undefined,
  },
];

/** The header note for a page: what it shows, or when the settings last changed. */
export const pageMeta = (
  settings: Remote<SettingsData, 'unavailable'>,
  page: SettingsPage,
): string => {
  if (settings.state === 'loading') return 'Loading';
  if (!settings.result.ok) return '';
  const data = settings.result.value;
  switch (page) {
    case 'profile':
    case 'preferences':
    case 'notifications':
    case 'models':
    case 'files':
      return '';
    case 'members':
      return membersMeta(data.members, data.invites);
    case 'keys':
      return data.keys === undefined ? '' : plural(data.keys.length, 'key', 'keys');
    case 'connections':
      return data.connections === undefined
        ? ''
        : plural(data.connections.tokens.length, 'token', 'tokens');
    case 'audit':
      return data.audit === undefined ? '' : changesOf(data.audit.count);
    case 'general':
    case 'budgets':
    case 'reminders':
    case 'signin':
    case 'pause':
      return data.lastChanged;
    default:
      page satisfies never;
      throw new Error('unreachable');
  }
};

/** The edgar.toml key each Sign-in setting writes. */
export const ACCESS_KEYS = {
  defaultRole: 'access.default_role',
  invitationDays: 'access.invitation_days',
} as const;

/** The roles someone who joins without an invitation can get, as edgar.toml writes them. */
export const JOIN_ROLES = [
  { value: 'viewer', label: 'Viewer' },
  { value: 'operator', label: 'Operator' },
  { value: 'admin', label: 'Admin' },
] as const;

/** The days an invitation can last, 1 to 7, as edgar.toml writes them. */
export const INVITATION_DAYS = ['1', '2', '3', '4', '5', '6', '7'].map((days) => ({
  value: days,
  label: plural(Number(days), 'day', 'days'),
}));
