import { describe, expect, test } from 'bun:test';
import type { Notice } from '@edgar/core';
import { filedNotice, trackerCard } from '../../src/feeds/mirror';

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
        sourceUrl: 'https://scanner.example.com/findings/41',
      },
      source: 'scanner',
    });
  });

  test('keeps the finding as the card until its card is filed, and names its source', () => {
    expect(filedNotice({ source: 'scanner' }, ready)).toEqual({
      ...ready,
      card: { ...finding, source: 'scanner', sourceUrl: finding.url },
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
