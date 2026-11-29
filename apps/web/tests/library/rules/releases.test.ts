import { describe, expect, test } from 'bun:test';
import { linkOf, noteOf, releasesOf } from '#web/library/rules/releases';
import { now } from '#tests/fixtures/runs';
import { commit, releaseNote, releasePage } from '#tests/fixtures/releases';

const zone = 'Europe/Paris';

describe('linkOf', () => {
  test('keeps a web address and drops any other scheme, so card text never runs as a link', () => {
    expect(linkOf('https://github.com/octo/example/pull/42')).toBe(
      'https://github.com/octo/example/pull/42',
    );
    expect(linkOf('http://example.com/card/1')).toBe('http://example.com/card/1');
    expect(linkOf('javascript:alert(1)')).toBeUndefined();
    expect(linkOf('data:text/html,hi')).toBeUndefined();
    expect(linkOf('/runs')).toBeUndefined();
    expect(linkOf('')).toBeUndefined();
  });
});

describe('noteOf', () => {
  test('a card shows why, what changed, its impact and its links, as text', () => {
    expect(noteOf(releaseNote(), now, zone)).toEqual({
      key: '00000000-0000-4000-8000-000000000011',
      why: 'Add the export button',
      card: { label: 'OCT-12', href: 'https://linear.app/acme/issue/OCT-12' },
      pull: { label: '#42', href: 'https://github.com/octo/example/pull/42' },
      merged: 'Yesterday 14:02',
      changed: 'The runs table gains an Export button that saves the page as CSV.',
      impact: 'Low risk: Only adds a button.',
      breaking: false,
      migration: undefined,
    });
  });

  test('a breaking card keeps its migration; a card with no plan has no change or impact', () => {
    const note = noteOf(
      releaseNote({
        breaking: true,
        migration: 'Rename [limits] cost to [limits] spend.',
        changed: null,
        impact: null,
        card: { key: null, url: 'javascript:alert(1)' },
      }),
      now,
      zone,
    );
    expect(note).toMatchObject({
      breaking: true,
      migration: 'Rename [limits] cost to [limits] spend.',
      changed: undefined,
      impact: undefined,
      card: { label: 'Card', href: undefined },
    });
    expect(
      noteOf(releaseNote({ impact: { risk: 'high', reason: 'Moves data.' } }), now, zone).impact,
    ).toBe('High risk: Moves data.');
  });
});

describe('releasesOf', () => {
  test('each release shows its short commit, environment, first deploy and a tally of its cards', () => {
    const page = releasePage([
      {
        notes: [releaseNote({ breaking: true, migration: 'Run edgar init again.' }), releaseNote()],
      },
      { environment: 'staging', deployedAt: '2026-11-03T07:30:00Z', notes: [releaseNote()] },
      { commit: 'fedcba9876543210fedcba9876543210fedcba98', notes: [] },
    ]);
    const shown = releasesOf(page, now, zone);
    expect(shown.map((release) => release.commit)).toEqual([
      { short: '0123456', full: commit },
      { short: '0123456', full: commit },
      { short: 'fedcba9', full: 'fedcba9876543210fedcba9876543210fedcba98' },
    ]);
    expect(
      shown.map((release) => [release.environment, release.deployed, release.summary]),
    ).toEqual([
      ['production', '09:44', '2 cards, 1 breaking'],
      ['staging', 'Nov 3 08:30', '1 card'],
      ['production', '09:44', 'No cards'],
    ]);
    expect(new Set(shown.map((release) => release.key)).size).toBe(3);
  });

  test('keeps the order edgard sends, breaking cards first', () => {
    const page = releasePage([
      { notes: [releaseNote({ why: 'Breaks', breaking: true }), releaseNote({ why: 'Adds' })] },
    ]);
    expect(releasesOf(page, now, zone)[0]?.notes.map((note) => note.why)).toEqual([
      'Breaks',
      'Adds',
    ]);
  });
});
