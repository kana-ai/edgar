import type { OutputOf } from '@edgar/contracts';
import { describe, expect, test } from 'bun:test';
import { auditInputOf, auditOf, firstAudit, peopleOf } from '#web/library/services/audit';

type Entry = OutputOf<'audit'>['entries'][number];

const now = new Date('2026-11-30T15:00:00Z');

/**
 * Builds an entry as the audit route answers it.
 * @param overrides What differs from a budget changed today by Ada.
 * @returns The entry.
 */
const entry = (overrides: Partial<Entry> = {}): Entry => ({
  at: '2026-11-30T11:20:00Z',
  actor: 'Ada Park',
  action: 'setting.changed',
  kind: 'setting',
  target: 'limits.run_usd',
  detail: { before: '25', after: '40' },
  ...overrides,
});

/**
 * Maps entries as one page of the first query.
 * @param entries The entries.
 * @returns The rows.
 */
const rowsOf = (entries: readonly Entry[]) =>
  auditOf({ entries: [...entries], count: 184, nextCursor: null }, firstAudit, [], now, 'UTC').rows;

describe('auditInputOf', () => {
  test('sends the page as an offset, the date as a time counted back from now, and only the filters set', () => {
    expect([
      auditInputOf(firstAudit, now),
      auditInputOf({ person: 'ada@example.com', kind: 'key', page: 3, size: 20 }, now),
    ]).toEqual([
      { limit: 10, offset: 0, since: '2026-10-31T15:00:00.000Z' },
      { limit: 20, offset: 40, person: 'ada@example.com', kind: 'key' },
    ]);
  });
});

describe('auditOf', () => {
  test('words a changed budget with its key and values, and says who changed it and when', () => {
    expect(rowsOf([entry()])).toEqual([
      {
        id: '2026-11-30T11:20:00Z-0',
        when: 'Today 11:20',
        who: 'Ada Park',
        change: 'Changed the per-run budget',
        line: 'limits.run_usd · 25 → 40',
        kind: 'setting',
        detail: {
          key: 'limits.run_usd',
          lines: [
            ['before', '25'],
            ['after', '40'],
            ['by', 'Ada Park'],
          ],
        },
      },
    ]);
  });

  test('words a pause from the command line, a resume, a key test and an unset setting', () => {
    const rows = rowsOf([
      entry({
        at: '2026-11-29T10:44:00Z',
        actor: null,
        action: 'work.paused',
        target: 'workspace',
        detail: { reason: 'Deploying' },
      }),
      entry({ action: 'work.resumed', target: 'workspace', detail: {} }),
      entry({
        action: 'key.tested',
        kind: 'key',
        target: 'OPENAI_API_KEY',
        detail: { result: 'refused' },
      }),
      entry({ target: 'workspace.title', detail: { before: null, after: 'Acme' } }),
    ]);
    expect(rows.map(({ when, who, change, line }) => [when, who, change, line])).toEqual([
      ['Yesterday 10:44', 'edgar CLI', 'Paused new work', 'pause.enabled · off → on'],
      ['Today 11:20', 'Ada Park', 'Resumed new work', 'pause.enabled · on → off'],
      ['Today 11:20', 'Ada Park', 'Tested a workspace key', 'OPENAI_API_KEY · Refused'],
      ['Today 11:20', 'Ada Park', 'Changed the workspace title', 'workspace.title · unset → Acme'],
    ]);
    expect(rows[0]?.detail.lines).toEqual([
      ['before', 'off'],
      ['after', 'on'],
      ['reason', 'Deploying'],
      ['from', 'edgar CLI'],
    ]);
  });

  test('words an action it does not know by its target, without a kind, and one whose detail is not as known the same way', () => {
    const rows = rowsOf([
      entry({ action: 'member.removed', kind: null, target: 'jon@example.com', detail: {} }),
      entry({ action: 'key.tested', kind: 'key', target: 'K', detail: { result: 'maybe' } }),
    ]);
    expect(rows.map(({ change, line, kind }) => [change, line, kind])).toEqual([
      ['Changed jon@example.com', 'member.removed', undefined],
      ['Changed K', 'key.tested', 'key'],
    ]);
  });
});

describe('peopleOf', () => {
  test('offers each member by name, filtered by their email', () => {
    expect(
      peopleOf([
        {
          id: 'ada@example.com',
          name: 'ada',
          email: 'ada@example.com',
          role: 'admin',
          lastActive: '',
          addedBy: '',
        },
      ]),
    ).toEqual([{ value: 'ada@example.com', label: 'ada' }]);
  });
});
