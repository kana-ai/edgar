import { describe, expect, test } from 'bun:test';
import type { Notice } from '@edgar/core';
import { z } from 'zod';
import { filedNotice, mirrorOf, trackerCard } from '../../src/feeds/mirror';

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
  };

  test("files a card on a tracker of another mount for any item, a person's report as much as a finding", () => {
    const filed = mirrorOf({ mount: 'reports', tracker: 'board' }, report, 'project-1:reports:7');
    expect(filed?.tracker).toBe('board');
    const desired = z
      .object({ key: z.string(), title: z.string(), body: z.string() })
      .parse(JSON.parse(filed?.desired ?? '{}'));
    expect(desired.key).toBe('project-1:reports:7');
    expect(desired.title).toBe('The export button does nothing');
    expect(desired.body).toContain('https://app.example.com/reports/7');
  });

  test("puts the feeder's label on the card when it sets one, and none otherwise", () => {
    const labelled = mirrorOf(
      { mount: 'reports', tracker: 'board', label: 'app-report' },
      report,
      'project-1:reports:7',
    );
    expect(JSON.parse(labelled?.desired ?? '{}')).toMatchObject({ labels: ['app-report'] });
    const plain = mirrorOf({ mount: 'reports', tracker: 'board' }, report, 'project-1:reports:7');
    expect(JSON.parse(plain?.desired ?? '{}')).not.toHaveProperty('labels');
  });

  test('files nothing when the feed writes back nowhere or to its own mount, where the item is already a card', () => {
    expect(mirrorOf({ mount: 'reports', tracker: 'none' }, report, 'k')).toBeUndefined();
    expect(mirrorOf({ mount: 'board', tracker: 'board' }, report, 'k')).toBeUndefined();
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
      },
      source: 'scanner',
    });
  });

  test('keeps the finding as the card until its card is filed, and names its source', () => {
    expect(filedNotice({ source: 'scanner' }, ready)).toEqual({
      ...ready,
      card: { ...finding, source: 'scanner' },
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
