import { describe, expect, test } from 'bun:test';
import {
  integrationsSummary,
  matchExtensions,
  statusOf,
} from '#ui/screens/integrations/list/extension-filters';
import type { Extension, Health } from '#ui/screens/integrations/types';

const failed: Health = {
  kind: 'problem',
  tone: 'bad',
  label: 'Check failed',
  icon: 'alert',
  attention: true,
};
const warn: Health = { ...failed, tone: 'wait', label: 'Needs a look', attention: false };

const row = (
  name: string,
  kind: Extension['kind'],
  health: Health,
  sub: string = kind,
): Extension => ({
  id: name,
  name,
  sub,
  logo: 'inbox',
  kind,
  health,
  lastSignal: 'Version 1.0.0',
  end: { kind: 'none' },
});

const rows = [
  row('github', 'tracker', { kind: 'healthy' }, 'feeder, tracker, forge · github-reviews'),
  row('slack', 'channel', failed),
  row('sym', 'feeder', warn, 'feeder, logs · sym-prod'),
];

describe('statusOf', () => {
  test('names a problem by its tone and anything else by its kind', () => {
    const healths: readonly Health[] = [failed, warn, { kind: 'healthy' }, { kind: 'paused' }];
    expect(healths.map((health) => statusOf(health))).toEqual([
      'failed',
      'warn',
      'healthy',
      'paused',
    ]);
  });
});

describe('matchExtensions', () => {
  test('finds words in the name or the line, any case, and keeps every row for blank words', () => {
    expect(matchExtensions(rows, '  SYM-PROD ', {}).map((e) => e.name)).toEqual(['sym']);
    expect(matchExtensions(rows, 'reviews', {}).map((e) => e.name)).toEqual(['github']);
    expect(matchExtensions(rows, ' ', {})).toEqual(rows);
  });

  test('keeps only the kind and the status set, together with the words', () => {
    expect(matchExtensions(rows, '', { kind: 'channel' }).map((e) => e.name)).toEqual(['slack']);
    expect(matchExtensions(rows, '', { status: 'warn' }).map((e) => e.name)).toEqual(['sym']);
    expect(matchExtensions(rows, 'git', { status: 'failed' })).toEqual([]);
  });
});

describe('integrationsSummary', () => {
  test('counts every extension and those that need a look', () => {
    expect(integrationsSummary(rows)).toBe('3 extensions · 2 need a look');
    expect(integrationsSummary(rows.slice(1, 2))).toBe('1 extension · 1 needs a look');
    expect(integrationsSummary(rows.slice(0, 1))).toBe('1 extension · all healthy');
  });
});
