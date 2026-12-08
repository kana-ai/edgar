import { describe, expect, test } from 'bun:test';
import {
  BUDGET_KEYS,
  budgetProblemOf,
  countRole,
  dollarsShown,
  dollarsWritten,
  emailsIn,
  kindsFor,
  matchMembers,
  membersMeta,
  pageMeta,
  pauseNote,
  quietLabel,
  reminderOptions,
  spentShare,
  waitLabel,
} from '#ui/screens/settings/settings-logic';
import { SETTINGS } from '#ui/screens/fixtures/index';
import type { Member, Role, SettingsData } from '#ui/screens/settings/types';

const member = (id: string, name: string, role: Role): Member => ({
  id,
  name,
  email: `${id}@acme.dev`,
  role,
  lastActive: 'Today',
  addedBy: 'Ada Park',
});

const MEMBERS = [
  member('ada', 'Ada Park', 'admin'),
  member('sam', 'Sam Ortiz', 'operator'),
  member('lena', 'Lena Roy', 'operator'),
];

describe('budgetProblemOf', () => {
  test('passes an amount above $0, and says nothing of a key that is not a budget', () => {
    expect(budgetProblemOf(BUDGET_KEYS.daily, '250', '150')).toBeUndefined();
    expect(budgetProblemOf(BUDGET_KEYS.perRun, '12.5', '150')).toBeUndefined();
    expect(budgetProblemOf(BUDGET_KEYS.perRun, '150', '150')).toBeUndefined();
    expect(budgetProblemOf(BUDGET_KEYS.perRun, '400', '')).toBeUndefined();
    expect(budgetProblemOf('workspace.name', '', '150')).toBeUndefined();
  });

  test('refuses what is not an amount above $0 up to $1,000,000', () => {
    const problem = 'Use an amount above $0 and up to $1,000,000, like 150.';
    expect(
      ['', '0', '3k', '-5', '1000001'].map((typed) =>
        budgetProblemOf(BUDGET_KEYS.monthly, typed, '150'),
      ),
    ).toEqual([problem, problem, problem, problem, problem]);
  });

  test('refuses a run budget above the daily budget', () => {
    expect(budgetProblemOf(BUDGET_KEYS.perRun, '400', '150')).toBe(
      "A run's budget can't be more than the daily budget ($150). Lower it, or raise the daily budget first.",
    );
  });
});

describe('spentShare', () => {
  test('shows the share of the daily budget, or that there is none', () => {
    expect(spentShare(8_420, '150')).toBe('56% of $150');
    expect(spentShare(8_420, '')).toBe('No daily budget');
  });
});

describe('emailsIn', () => {
  test('splits on commas, spaces and lines and drops what isn’t an address', () => {
    expect(emailsIn('priya@acme.dev, omar@acme.dev\nnot-an-email;zoe@acme.dev')).toEqual([
      'priya@acme.dev',
      'omar@acme.dev',
      'zoe@acme.dev',
    ]);
  });
});

describe('members', () => {
  test('words counts the way the header does', () => {
    expect(membersMeta(MEMBERS, [])).toBe('3 members');
    expect(
      membersMeta(MEMBERS, [
        { email: 'noor@acme.dev', role: 'operator', left: '6 days left', addedBy: 'Ada' },
      ]),
    ).toBe('3 members · 1 invite');
    expect(countRole(MEMBERS, 'operator')).toBe(2);
  });

  test('matches name or email, ignoring case and spaces', () => {
    expect(matchMembers(MEMBERS, ' LENA ').map((m) => m.id)).toEqual(['lena']);
    expect(matchMembers(MEMBERS, 'sam@').map((m) => m.id)).toEqual(['sam']);
    expect(matchMembers(MEMBERS, '')).toBe(MEMBERS);
  });
});

describe('dollars', () => {
  test('shows thousands commas and writes digits only', () => {
    expect(dollarsShown('3000')).toBe('3,000');
    expect(dollarsShown('3k')).toBe('3k');
    expect(dollarsWritten(' 3,000 ')).toBe('3000');
  });
});

describe('model keys', () => {
  const loaded = (value: SettingsData) =>
    ({ state: 'loaded', result: { ok: true, value } }) as const;

  test('offers a subscription for a provider whose subscription is a token or a login file, and none before a provider is chosen', () => {
    const kinds = (subscription: 'token' | 'login') =>
      kindsFor({
        id: 'acme',
        name: 'Acme',
        labels: { api_key: 'Acme API key', subscription: 'Acme plan' },
        subscription,
      }).map((kind) => [kind.value, kind.disabled === true, kind.description]);
    expect([kinds('token'), kinds('login'), kindsFor(undefined)[1]?.disabled]).toEqual([
      [
        ['api_key', false, 'From the provider console'],
        ['subscription', false, 'Acme plan token'],
      ],
      [
        ['api_key', false, 'From the provider console'],
        ['subscription', false, 'Acme plan file'],
      ],
      true,
    ]);
  });

  test('counts the keys in the header, and says nothing when they did not load', () => {
    expect(pageMeta(loaded(SETTINGS), 'keys')).toBe('2 keys');
    expect(pageMeta(loaded({ ...SETTINGS, keys: [] }), 'keys')).toBe('0 keys');
    expect(pageMeta(loaded({ ...SETTINGS, keys: undefined }), 'keys')).toBe('');
    expect(pageMeta(loaded(SETTINGS), 'connections')).toBe('2 tokens');
    expect(pageMeta(loaded({ ...SETTINGS, connections: undefined }), 'connections')).toBe('');
  });

  test('counts the changes the audit filters keep, one in the singular, and says nothing when they did not load', () => {
    const audit = SETTINGS.audit;
    if (audit === undefined) throw new Error('the fixture has no audit log');
    expect([
      pageMeta(loaded({ ...SETTINGS, audit: { ...audit, count: 1840 } }), 'audit'),
      pageMeta(loaded({ ...SETTINGS, audit: { ...audit, count: 1 } }), 'audit'),
      pageMeta(loaded({ ...SETTINGS, audit: undefined }), 'audit'),
    ]).toEqual(['1,840 changes', '1 change', '']);
  });
});

describe('pauseNote', () => {
  test('says who paused, when, and how many runs wait, in the singular for one', () => {
    const paused = { by: 'Ada Park', at: '14:20', reason: '', waiting: 3 };
    expect([pauseNote(paused), pauseNote({ ...paused, waiting: 1 })]).toEqual([
      'Paused by Ada Park at 14:20. 3 runs are waiting to start.',
      'Paused by Ada Park at 14:20. 1 run is waiting to start.',
    ]);
  });
});

describe('reminders', () => {
  test('words a wait and quiet hours the way people read them', () => {
    expect([
      waitLabel('1m'),
      waitLabel('30m'),
      waitLabel('1h'),
      waitLabel('24h'),
      waitLabel('2d'),
    ]).toEqual(['1 minute', '30 minutes', '1 hour', '24 hours', '2d']);
    expect([quietLabel('20:00-08:00'), quietLabel('off')]).toEqual(['20:00 to 08:00', 'None']);
  });

  test('offers the saved value when edgar.toml holds one the list does not', () => {
    expect(reminderOptions(['1h', '4h'], '4h', waitLabel)).toEqual([
      { value: '1h', label: '1 hour' },
      { value: '4h', label: '4 hours' },
    ]);
    expect(reminderOptions(['1h', '4h'], '90m', waitLabel).at(-1)).toEqual({
      value: '90m',
      label: '90 minutes',
    });
  });
});
