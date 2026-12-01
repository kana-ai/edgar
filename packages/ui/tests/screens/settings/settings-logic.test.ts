import { describe, expect, test } from 'bun:test';
import {
  countRole,
  dollarsShown,
  dollarsWritten,
  emailsIn,
  keyName,
  matchMembers,
  membersMeta,
  meterOf,
  pageMeta,
  pauseNote,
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

describe('meterOf', () => {
  test('turns amber at the warning share and red at the limit', () => {
    expect(meterOf(4_120, 15_000, 0.8)).toEqual({ percent: 27, tone: 'ok' });
    expect(meterOf(13_840, 15_000, 0.8)).toEqual({ percent: 92, tone: 'wait' });
    expect(meterOf(15_000, 15_000, 0.8)).toEqual({ percent: 100, tone: 'bad' });
    expect(meterOf(0, 0, 0.8).tone).toBe('bad');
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

  test('names an API key by its provider, and a subscription by its product', () => {
    expect(keyName({ provider: 'anthropic', kind: 'subscription' })).toBe('Claude subscription');
    expect(keyName({ provider: 'openai', kind: 'subscription' })).toBe('ChatGPT subscription');
    expect(keyName({ provider: 'anthropic', kind: 'api_key' })).toBe('Anthropic API key');
    expect(keyName({ provider: 'openai', kind: 'api_key' })).toBe('OpenAI API key');
  });

  test('counts the keys in the header, and says nothing when they did not load', () => {
    expect(pageMeta(loaded(SETTINGS), 'keys')).toBe('2 keys');
    expect(pageMeta(loaded({ ...SETTINGS, keys: [] }), 'keys')).toBe('0 keys');
    expect(pageMeta(loaded({ ...SETTINGS, keys: undefined }), 'keys')).toBe('');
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
