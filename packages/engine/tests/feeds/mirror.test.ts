import { describe, expect, test } from 'bun:test';
import { fence, untrusted, upstreamId, type Notice } from '@edgar/core';
import { z } from 'zod';
import type { CardName } from '../../src/delivery/public';
import {
  cardNamed,
  filedNotice,
  mirrorOf,
  namedCard,
  namedKey,
  namingOf,
  trackerCard,
  trackerNaming,
  type Mirror,
} from '../../src/feeds/mirror';

describe('trackerCard', () => {
  test("writes back to the card filed for a run, else to the run's own item, and nowhere without a tracker", () => {
    const filed = { tracker: 'linear', card: 'card-1' };
    expect(trackerCard(filed, 'finding-1')).toEqual({ extension: 'linear', target: 'card-1' });
    expect(trackerCard({ tracker: 'linear' }, 'ENG-1')).toEqual({
      extension: 'linear',
      target: 'ENG-1',
    });
    expect(trackerCard({ tracker: 'linear' }, null)).toBeUndefined();
    expect(trackerCard({ tracker: 'none', card: 'card-1' }, 'finding-1')).toBeUndefined();
    expect(trackerCard({}, 'finding-1')).toBeUndefined();
  });

  test('writes nowhere for a run whose card waits to be named or filed, since its own item is no card on the tracker, and to its card once it has one', () => {
    expect(trackerCard({ tracker: 'linear', held: true }, 'acme/web#12')).toBeUndefined();
    const named = { tracker: 'linear', held: true, card: 'card-1' };
    expect(trackerCard(named, 'acme/web#12')).toEqual({ extension: 'linear', target: 'card-1' });
  });
});

/**
 * Reads the card a plan files or names, none for a run that files none or waits.
 * @param mirror The plan.
 * @returns The card, or undefined.
 */
function planned(mirror: Mirror | 'held' | undefined): Mirror | undefined {
  return typeof mirror === 'object' ? mirror : undefined;
}

/**
 * Reads the text of the card a plan files.
 * @param mirror The plan.
 * @returns The card's text, or an empty text when it files none.
 */
function desiredBody(mirror: Mirror | undefined): string {
  return z.object({ body: z.string() }).parse(JSON.parse(mirror?.desired ?? '{"body":""}')).body;
}

describe('mirrorOf', () => {
  const report = {
    title: 'The export button does nothing',
    body: 'Clicking Export on the reports page does nothing.',
    url: 'https://app.example.com/reports/7',
    machine: false,
  };
  const reports = { mount: 'reports', kind: 'app', tracker: 'board', trackerKind: 'cards' };

  test("files a card on a tracker of another kind for any item, a person's report as much as a finding", () => {
    const filed = planned(mirrorOf(reports, report, 'project-1:reports:7'));
    expect(filed?.tracker).toBe('board');
    const desired = z
      .object({ key: z.string(), title: z.string(), body: z.string() })
      .parse(JSON.parse(filed?.desired ?? '{}'));
    expect(desired.key).toBe('project-1:reports:7');
    expect(desired.title).toBe('The export button does nothing');
    expect(desired.body).toContain('https://app.example.com/reports/7');
  });

  test("carries the item's whole text under the line naming where it came from, without the lines that fence the text for agents", () => {
    const body = [
      'Error rate rose on the export service.',
      fence(untrusted('TypeError: rows is undefined\n  at export (export.ts:12)'), 'logs'),
      'Seen 14 times in the last hour.',
    ].join('\n');
    const filed = planned(mirrorOf(reports, { ...report, body }, 'k'));
    expect(desiredBody(filed)).toBe(
      [
        'EDGAR is working on this item from reports: https://app.example.com/reports/7',
        '',
        'Error rate rose on the export service.',
        'TypeError: rows is undefined',
        '  at export (export.ts:12)',
        'Seen 14 times in the last hour.',
      ].join('\n'),
    );
    expect(desiredBody(planned(mirrorOf(reports, { ...report, body: ' ' }, 'k')))).toBe(
      'EDGAR is working on this item from reports: https://app.example.com/reports/7',
    );
  });

  test('cuts text past what a card takes at the last whole line that fits, and says the rest is in EDGAR', () => {
    const lead = 'EDGAR is working on this item from reports: https://app.example.com/reports/7';
    const rest = '\n\nThe rest of this item is in EDGAR: https://app.example.com/reports/7';
    const fits = 60_000 - lead.length - 2;
    const exact = desiredBody(
      planned(mirrorOf(reports, { ...report, body: 'x'.repeat(fits) }, 'k')),
    );
    expect(exact).toBe(`${lead}\n\n${'x'.repeat(fits)}`);
    const line = 'y'.repeat(60_000 - lead.length - 2 - rest.length - 1);
    const over = `${line}\n${'z'.repeat(100)}\n${'w'.repeat(100)}`;
    const cut = desiredBody(planned(mirrorOf(reports, { ...report, body: over }, 'k')));
    expect(cut).toBe(`${lead}\n\n${line}${rest}`);
    expect(cut.length).toBe(60_000 - 1);
    const edge = `${line}z\n${'w'.repeat(100)}`;
    const atEdge = desiredBody(planned(mirrorOf(reports, { ...report, body: edge }, 'k')));
    expect(atEdge).toBe(`${lead}\n\n${line}z${rest}`);
    expect(atEdge.length).toBe(60_000);
  });

  test("files nothing for a person's card read through one mount of a system and written back through another of the same system", () => {
    const second = {
      mount: 'cards',
      kind: 'cards',
      tracker: 'private-cards',
      trackerKind: 'cards',
    };
    expect(mirrorOf(second, report, 'k')).toBeUndefined();
    expect(planned(mirrorOf(second, { ...report, machine: true }, 'k'))?.tracker).toBe(
      'private-cards',
    );
  });

  test("files only a machine's item when the tracker's kind is not known", () => {
    const unknown = { ...reports, trackerKind: undefined };
    expect(mirrorOf(unknown, report, 'k')).toBeUndefined();
    expect(planned(mirrorOf(unknown, { ...report, machine: true }, 'k'))?.tracker).toBe('board');
  });

  test("puts the feeder's label on the card when it sets one, and none otherwise", () => {
    const labelled = planned(
      mirrorOf({ ...reports, label: 'app-report' }, report, 'project-1:reports:7'),
    );
    expect(JSON.parse(labelled?.desired ?? '{}')).toMatchObject({ labels: ['app-report'] });
    const plain = planned(mirrorOf(reports, report, 'project-1:reports:7'));
    expect(JSON.parse(plain?.desired ?? '{}')).not.toHaveProperty('labels');
  });

  test('files nothing when the feed writes back nowhere or to its own mount, where the item is already a card', () => {
    const machine = { ...report, machine: true };
    expect(mirrorOf({ ...reports, tracker: 'none' }, machine, 'k')).toBeUndefined();
    expect(mirrorOf({ ...reports, tracker: 'reports' }, machine, 'k')).toBeUndefined();
  });

  test('uses by its id the card an item names on the tracker, with nothing to file, and only where it would file one', () => {
    const card = { id: upstreamId.parse('card-12'), key: 'ACME-12', url: 'https://board/ACME-12' };
    const named = { ...report, named: card };
    expect(mirrorOf(reports, named, 'k')).toEqual({ tracker: 'board', id: card.id, named: card });
    expect(mirrorOf({ ...reports, tracker: 'reports' }, named, 'k')).toBeUndefined();
  });

  test('holds a run whose card could not be told only where it would file one, never where it writes back to its own item or nowhere', () => {
    const held = { ...report, named: 'held' } as const;
    expect(mirrorOf(reports, held, 'k')).toBe('held');
    expect(mirrorOf({ ...reports, tracker: 'reports' }, held, 'k')).toBeUndefined();
    expect(mirrorOf({ ...reports, tracker: 'none' }, held, 'k')).toBeUndefined();
  });
});

describe('namedKey', () => {
  const keys = /\b(?:ACME|OPS)-\d+\b/;

  test('finds the first key of the tracker in the title, then the branch in any case, then the text', () => {
    const item = { title: 'Fix the footer', body: 'Part of OPS-3.' };
    expect(namedKey({ ...item, title: 'Fix the footer (ACME-12)' }, keys)).toBe('ACME-12');
    expect(namedKey({ ...item, branch: 'jo/acme-34-footer' }, keys)).toBe('ACME-34');
    expect(namedKey(item, keys)).toBe('OPS-3');
  });

  test('finds a key in the text only when the text names exactly one card, however often', () => {
    const item = { title: 'Fix the footer', body: '' };
    expect(namedKey({ ...item, body: 'Part of OPS-3, like ACME-12.' }, keys)).toBeUndefined();
    expect(namedKey({ ...item, body: 'OPS-3, and again OPS-3.' }, keys)).toBe('OPS-3');
    const titled = { title: 'ACME-12', body: 'Like OPS-3 and ACME-4.' };
    expect(namedKey(titled, keys)).toBe('ACME-12');
  });

  test('finds none for a key of another prefix, a prefix inside a word, or a tracker that declares none', () => {
    const item = { title: 'Fix OTHER-9 and XACME-1', branch: 'main', body: 'AES-256' };
    expect(namedKey(item, keys)).toBeUndefined();
    expect(namedKey({ ...item, title: 'ACME-12' }, undefined)).toBeUndefined();
  });
});

describe('cardNamed', () => {
  const keys = /\bACME-\d+\b/;
  const cards = new Map<string, CardName>([
    ['ACME-12', { kind: 'found', id: upstreamId.parse('card-12'), key: 'ACME-12', url: 'u' }],
    ['ACME-34', { kind: 'missing' }],
    ['ACME-56', { kind: 'unread' }],
  ]);
  const named = (title: string) => ({ title, body: '' });

  test("names the card the tracker found by its id, none for a key it has no card of or no key, and holds the item while the key's card was not read", () => {
    expect(cardNamed(named('ACME-12'), { keys, cards })).toEqual({
      id: upstreamId.parse('card-12'),
      key: 'ACME-12',
      url: 'u',
    });
    expect(cardNamed(named('ACME-34'), { keys, cards })).toBeUndefined();
    expect(cardNamed(named('Fix the footer'), { keys, cards })).toBeUndefined();
    expect(cardNamed(named('ACME-56'), { keys, cards })).toBe('held');
    expect(cardNamed(named('ACME-78'), { keys, cards })).toBe('held');
  });

  test('holds every item of a tracker the tick reads names for but did not read, and names none when the tick reads none', () => {
    const names = new Map([['board', { keys, cards }]]);
    expect(cardNamed(named('ACME-12'), trackerNaming(names, 'other'))).toBe('held');
    expect(cardNamed(named('Fix it'), trackerNaming(names, 'other'))).toBe('held');
    expect(cardNamed(named('ACME-34'), trackerNaming(names, 'board'))).toBeUndefined();
    expect(cardNamed(named('ACME-12'), trackerNaming(undefined, 'board'))).toBeUndefined();
  });

  test("holds every item while the tracker's keys were not read, and names none when it names no card by key", () => {
    expect(cardNamed(named('Fix the footer'), { keys: 'unread', cards })).toBe('held');
    expect(cardNamed(named('ACME-12'), { keys: undefined, cards })).toBeUndefined();
    expect(cardNamed(named('ACME-12'), undefined)).toBeUndefined();
  });
});

const finding = {
  id: undefined,
  url: 'https://scanner.example.com/findings/41',
  title: 'Old lodash',
  source: undefined,
};

const ready: Notice = {
  kind: 'pulls_ready',
  card: finding,
  change: 'security_fix',
  summary: 'Update lodash',
  source: undefined,
  behalf: undefined,
  pulls: [],
  risk: undefined,
};

describe('filedNotice', () => {
  test('names the card filed for a finding, with the mount as the source linked to the finding', () => {
    const settings = {
      source: 'scanner',
      filed: { key: 'ENG-700', url: 'https://tracker.example.com/issue/ENG-700' },
    };
    expect(filedNotice(settings, ready)).toEqual({
      ...ready,
      card: {
        id: 'ENG-700',
        url: 'https://tracker.example.com/issue/ENG-700',
        title: 'Old lodash',
        source: 'scanner',
        finding: 'https://scanner.example.com/findings/41',
      },
      source: 'scanner',
    });
  });

  test('keeps no key and no card link until its card is filed, and names its source with the finding', () => {
    expect(filedNotice({ source: 'scanner' }, ready)).toEqual({
      ...ready,
      card: {
        id: undefined,
        url: undefined,
        title: 'Old lodash',
        source: 'scanner',
        finding: 'https://scanner.example.com/findings/41',
      },
      source: 'scanner',
    });
  });

  test("names the source of a review done for its headline, and never links a finding's own page before its card is filed", () => {
    const done: Notice = {
      kind: 'review_done',
      card: finding,
      summary: 'Performed the requested review and fixes.',
      behalf: undefined,
      pulls: [],
      risk: undefined,
    };
    expect(filedNotice({ source: 'scanner' }, done)).toEqual({
      ...done,
      card: { ...finding, url: undefined, source: 'scanner' },
      source: 'scanner',
    });
  });

  test("leaves a person's card and a notice with no card as they are", () => {
    const health: Notice = { kind: 'health', state: 'daily', summary: 'All good.' };
    expect(filedNotice({ mode: 'feeder_team' }, ready)).toEqual(ready);
    expect(filedNotice({ source: 'scanner' }, health)).toEqual(health);
  });

  test("drops a machine item's own link, the finding too, when the run's filed card cannot be read, and any link when its source cannot be read", () => {
    const query = 'https://logs.example.com/query?project=web';
    const logged: Notice = { ...ready, card: { ...finding, url: query } };
    for (const settings of [{ source: 'logs', filed: { key: '' } }, { source: 7 }, undefined]) {
      const named = filedNotice(settings, logged);
      expect(JSON.stringify(named)).not.toContain(query);
    }
  });

  test("keeps a person's card link when only the run's filed card cannot be read", () => {
    expect(filedNotice({ filed: { key: '' } }, ready)).toEqual(ready);
  });
});

describe('namedCard', () => {
  const log = {
    key: 'LOG-9',
    url: 'https://logs.example.com/query?project=web&q=severity%3DERROR',
  };
  const card = { key: 'ENG-412', url: 'https://tracker.example.com/issue/ENG-412' };
  const filed = { key: 'ABC-123', url: 'https://tracker.example.com/issue/ABC-123' };
  const none = { key: undefined, url: undefined };
  const at = { from: 'issues', tracker: 'board' };

  test('names the card filed for a run first, whoever wrote its item', () => {
    expect(namedCard({ ...at, filed, machine: true }, log, 'internal')).toEqual(filed);
    expect(namedCard({ ...at, filed, machine: false }, card, 'internal')).toEqual(filed);
  });

  test("names a person's card by its own key and link when nothing was filed for it", () => {
    const person = { ...at, filed: undefined, machine: false };
    expect(namedCard(person, card, 'internal')).toEqual(card);
    expect(namedCard(person, { url: card.url }, 'internal')).toEqual({
      key: undefined,
      url: card.url,
    });
  });

  test("never shows a machine finding's own key or link, so it is named by its title until its card is filed", () => {
    expect(namedCard({ ...at, filed: undefined, machine: true }, log, 'internal')).toEqual(none);
    expect(namedCard({ ...at, filed: undefined, machine: true }, log, { mount: 'issues' })).toEqual(
      none,
    );
  });

  test('shows a card filed on a private board only in text posted to that board, never on a public issue', () => {
    const naming = { ...at, filed, machine: false };
    expect(namedCard(naming, card, { mount: 'board' })).toEqual(filed);
    expect(namedCard(naming, card, { mount: 'issues' })).toEqual(none);
  });

  test("shows a person's card only in text posted to the mount it came from", () => {
    const naming = { ...at, filed: undefined, machine: false };
    expect(namedCard(naming, card, { mount: 'issues' })).toEqual(card);
    expect(namedCard(naming, card, { mount: 'board' })).toEqual(none);
  });

  test('names a card by its title alone when the mount the text goes to, or the one the card lives on, is not known', () => {
    expect(namedCard({ ...at, filed, machine: false }, card, { mount: undefined })).toEqual(none);
    const homeless = { from: undefined, tracker: undefined, filed: undefined, machine: false };
    expect(namedCard(homeless, card, { mount: undefined })).toEqual(none);
  });

  test("never returns a machine item's own link, whatever the run filed or where the text goes", () => {
    for (const naming of [
      { ...at, filed, machine: true },
      { ...at, filed: undefined, machine: true },
    ])
      for (const to of ['internal', { mount: 'issues' }, { mount: 'board' }] as const)
        expect(namedCard(naming, log, to).url).not.toBe(log.url);
  });
});

describe('namingOf', () => {
  const filed = { key: 'ABC-123', url: 'https://tracker.example.com/issue/ABC-123' };

  test("reads the filed card, a machine item's source and the tracker from a run's settings, with the mount its item came from", () => {
    expect(namingOf({ source: 'logs', filed, tracker: 'board' }, 'logs')).toEqual({
      filed,
      machine: true,
      from: 'logs',
      tracker: 'board',
    });
    expect(namingOf({ mode: 'feeder_team', tracker: 'issues' }, 'issues')).toEqual({
      filed: undefined,
      machine: false,
      from: 'issues',
      tracker: 'issues',
    });
  });

  test('reads a source it cannot read as a machine item, and keeps a readable source past a filed card it cannot read', () => {
    expect(namingOf(undefined, undefined).machine).toBe(true);
    expect(namingOf({ source: 7 }, undefined).machine).toBe(true);
    expect(namingOf({ source: 'logs', filed: { key: '' } }, undefined)).toMatchObject({
      filed: undefined,
      machine: true,
    });
    expect(namingOf({ filed: { key: '' } }, undefined)).toMatchObject({
      filed: undefined,
      machine: false,
    });
  });
});
