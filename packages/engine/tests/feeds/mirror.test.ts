import { describe, expect, test } from 'bun:test';
import type { Notice } from '@edgar/core';
import { z } from 'zod';
import {
  filedNotice,
  mirrorOf,
  namedCard,
  namingOf,
  trackerCard,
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
});

describe('mirrorOf', () => {
  const report = {
    title: 'The export button does nothing',
    url: 'https://app.example.com/reports/7',
    machine: false,
  };
  const reports = { mount: 'reports', kind: 'app', tracker: 'board', trackerKind: 'cards' };

  test("files a card on a tracker of another kind for any item, a person's report as much as a finding", () => {
    const filed = mirrorOf(reports, report, 'project-1:reports:7');
    expect(filed?.tracker).toBe('board');
    const desired = z
      .object({ key: z.string(), title: z.string(), body: z.string() })
      .parse(JSON.parse(filed?.desired ?? '{}'));
    expect(desired.key).toBe('project-1:reports:7');
    expect(desired.title).toBe('The export button does nothing');
    expect(desired.body).toContain('https://app.example.com/reports/7');
  });

  test("files nothing for a person's card read through one mount of a system and written back through another of the same system", () => {
    const second = {
      mount: 'cards',
      kind: 'cards',
      tracker: 'private-cards',
      trackerKind: 'cards',
    };
    expect(mirrorOf(second, report, 'k')).toBeUndefined();
    expect(mirrorOf(second, { ...report, machine: true }, 'k')?.tracker).toBe('private-cards');
  });

  test("files only a machine's item when the tracker's kind is not known", () => {
    const unknown = { ...reports, trackerKind: undefined };
    expect(mirrorOf(unknown, report, 'k')).toBeUndefined();
    expect(mirrorOf(unknown, { ...report, machine: true }, 'k')?.tracker).toBe('board');
  });

  test("puts the feeder's label on the card when it sets one, and none otherwise", () => {
    const labelled = mirrorOf({ ...reports, label: 'app-report' }, report, 'project-1:reports:7');
    expect(JSON.parse(labelled?.desired ?? '{}')).toMatchObject({ labels: ['app-report'] });
    const plain = mirrorOf(reports, report, 'project-1:reports:7');
    expect(JSON.parse(plain?.desired ?? '{}')).not.toHaveProperty('labels');
  });

  test('files nothing when the feed writes back nowhere or to its own mount, where the item is already a card', () => {
    const machine = { ...report, machine: true };
    expect(mirrorOf({ ...reports, tracker: 'none' }, machine, 'k')).toBeUndefined();
    expect(mirrorOf({ ...reports, tracker: 'reports' }, machine, 'k')).toBeUndefined();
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

  test("leaves a person's card, a notice with no card, and unreadable settings as they are", () => {
    const health: Notice = { kind: 'health', state: 'daily', summary: 'All good.' };
    expect(filedNotice({ mode: 'feeder_team' }, ready)).toEqual(ready);
    expect(filedNotice({ source: 'scanner' }, health)).toEqual(health);
    expect(filedNotice({ filed: { key: '' } }, ready)).toEqual(ready);
  });
});

describe('namedCard', () => {
  const log = { key: 'LOG-9', url: 'https://logs.example.com/query?project=web&q=severity%3DERROR' };
  const card = { key: 'ENG-412', url: 'https://tracker.example.com/issue/ENG-412' };
  const filed = { key: 'ABC-123', url: 'https://tracker.example.com/issue/ABC-123' };

  test('names the card filed for a run first, whoever wrote its item', () => {
    expect(namedCard({ filed, machine: true }, log)).toEqual(filed);
    expect(namedCard({ filed, machine: false }, card)).toEqual(filed);
  });

  test("names a person's card by its own key and link when nothing was filed for it", () => {
    expect(namedCard({ filed: undefined, machine: false }, card)).toEqual(card);
    expect(namedCard({ filed: undefined, machine: false }, { url: card.url })).toEqual({
      key: undefined,
      url: card.url,
    });
  });

  test("never shows a machine finding's own key or link, so it is named by its title until its card is filed", () => {
    expect(namedCard({ filed: undefined, machine: true }, log)).toEqual({
      key: undefined,
      url: undefined,
    });
  });

  test("never returns a machine item's own link, whatever the run filed", () => {
    for (const naming of [
      { filed, machine: true },
      { filed: undefined, machine: true },
    ])
      expect(namedCard(naming, log).url).not.toBe(log.url);
  });
});

describe('namingOf', () => {
  test("reads the filed card and a machine item's source from a run's settings", () => {
    const filed = { key: 'ABC-123', url: 'https://tracker.example.com/issue/ABC-123' };
    expect(namingOf({ source: 'logs', filed })).toEqual({ filed, machine: true });
    expect(namingOf({ source: 'logs' })).toEqual({ filed: undefined, machine: true });
    expect(namingOf({ mode: 'feeder_team' })).toEqual({ filed: undefined, machine: false });
  });

  test('reads settings it cannot read as a machine item with no filed card, so no raw link is shown', () => {
    expect(namingOf(undefined)).toEqual({ filed: undefined, machine: true });
    expect(namingOf({ filed: { key: '' } })).toEqual({ filed: undefined, machine: true });
  });
});
