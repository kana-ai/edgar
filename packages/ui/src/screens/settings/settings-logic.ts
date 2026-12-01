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

export type MeterTone = 'ok' | 'wait' | 'bad';

/** How full a limit is: the share rounded to a whole percent, amber from the warning, red at 100. */
export const meterOf = (
  spentCents: number,
  limitCents: number,
  warnAt: number,
): { readonly percent: number; readonly tone: MeterTone } => {
  const share = limitCents <= 0 ? 1 : spentCents / limitCents;
  const percent = Math.round(share * 100);
  if (share >= 1) return { percent, tone: 'bad' };
  return { percent, tone: share >= warnAt ? 'wait' : 'ok' };
};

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
