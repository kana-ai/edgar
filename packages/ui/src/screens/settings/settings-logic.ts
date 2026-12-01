import type { Remote } from '#ui/screens/frame/index';
import type {
  Invite,
  KeyProvider,
  Member,
  ModelKey,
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

/** How people write each provider's name. */
export const PROVIDER_NAMES = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
} as const satisfies Record<KeyProvider, string>;

/** The product a subscription belongs to, by provider. */
const SUBSCRIPTION_NAMES = {
  anthropic: 'Claude',
  openai: 'ChatGPT',
} as const satisfies Record<KeyProvider, string>;

/** "Anthropic API key", "Claude subscription". */
export const keyName = (modelKey: Pick<ModelKey, 'provider' | 'kind'>): string =>
  modelKey.kind === 'api_key'
    ? `${PROVIDER_NAMES[modelKey.provider]} API key`
    : `${SUBSCRIPTION_NAMES[modelKey.provider]} subscription`;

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
      return '';
    case 'members':
      return membersMeta(data.members, data.invites);
    case 'keys':
      return data.keys === undefined ? '' : plural(data.keys.length, 'key', 'keys');
    case 'files':
      return data.files.some((file) => file.problem !== undefined)
        ? 'edgar.toml · 1 problem'
        : data.lastChanged;
    case 'audit':
      return data.audit === undefined ? '' : changesOf(data.audit.count);
    case 'general':
    case 'budgets':
    case 'reminders':
    case 'pause':
      return data.lastChanged;
    default:
      page satisfies never;
      throw new Error('unreachable');
  }
};
