import type { OutputOf } from '@edgar/contracts';
import { describe, expect, test } from 'bun:test';
import { feederOf, pausedOf, triageOf, whenOf } from '#web/library/services/feeder';

type Item = OutputOf<'feederItems'>['items'][number];

const now = new Date('2026-12-01T15:00:00.000Z');

const item = (overrides: Partial<Item>): Item => ({
  id: '0193a4f2-0000-7000-8000-000000000001',
  project: 'acme',
  feed: 'incidents',
  title: 'api.example.com is down',
  body: 'The monitor stopped answering.',
  receivedAt: '2026-12-01T14:21:00.000Z',
  state: 'open',
  run: null,
  ...overrides,
});

const run = (
  state: NonNullable<Item['run']>['state'],
  outcome: NonNullable<Item['run']>['outcome'] = null,
) => ({
  runId: '0193a4f2-1111-7000-8000-000000000002',
  state,
  outcome,
});

const project: OutputOf<'feeder'>['projects'][number] = {
  project: 'acme',
  feeds: ['incidents'],
  status: 'active',
  paused: null,
  readAt: '2026-12-01T14:58:00.000Z',
  failures: 0,
  lastFailure: null,
  week: { came: 14, started: 6, declined: 3, waiting: 2 },
};

describe('triageOf', () => {
  test('names what came of an item by its run, its outcome, or no run', () => {
    expect(
      [
        item({}),
        item({ run: run('running') }),
        item({ run: run('cancelled', 'declined') }),
        item({ run: run('waiting', 'review') }),
        item({ run: run('succeeded') }),
        item({ run: run('failed') }),
      ].map((each) => triageOf(each)),
    ).toEqual([
      { kind: 'held', label: 'No run' },
      { kind: 'run', label: 'Running' },
      { kind: 'ignored', label: 'Nothing to do' },
      { kind: 'asked', label: 'Pull request to review' },
      { kind: 'merged', label: 'Done' },
      { kind: 'held', label: 'Run failed' },
    ]);
  });
});

describe('whenOf', () => {
  test('gives the clock alone today, and the day with the clock before', () => {
    expect(whenOf('2026-12-01T09:05:00.000Z', now, 'UTC')).toBe('at 09:05');
    expect(whenOf('2026-11-28T09:05:00.000Z', now, 'UTC')).toBe('on Sat, 09:05');
  });
});

describe('pausedOf', () => {
  test('says who paused the feeder, when and why, or EDGAR with no reason, and nothing while it reads', () => {
    const at = '2026-12-01T14:22:00.000Z';
    expect(pausedOf(project, now, 'UTC')).toBeUndefined();
    expect(
      pausedOf(
        { ...project, status: 'paused', paused: { by: 'Ada Park', at, reason: 'Load test' } },
        now,
        'UTC',
      ),
    ).toStartWith('Paused by Ada Park at 14:22: “Load test”.');
    expect(
      pausedOf(
        { ...project, status: 'paused', paused: { by: null, at, reason: null } },
        now,
        'UTC',
      ),
    ).toStartWith('Paused by EDGAR at 14:22.');
  });
});

describe('feederOf', () => {
  test('shows the week as tiles, each item with its run, and which page of how many items it is', () => {
    const items = {
      items: [
        item({ run: run('running') }),
        item({ id: '0193a4f2-0000-7000-8000-000000000003', state: 'closed' }),
      ],
      count: 9,
    };
    const shown = feederOf(
      { mount: 'uptimerobot', projects: [project] },
      project,
      items,
      { page: 2, size: 20 },
      now,
      'UTC',
    );
    expect(shown.tiles.map((tile) => tile.value)).toEqual(['14', '6', '3', '2']);
    expect(shown.items.map((row) => [row.triage.label, row.result])).toEqual([
      ['Running', 'Run 0193a4f2'],
      ['No run', 'Closed upstream'],
    ]);
    expect(shown.details['0193a4f2-0000-7000-8000-000000000001']?.runId).toBe(
      '0193a4f2-1111-7000-8000-000000000002',
    );
    expect(shown.page).toEqual({ index: 2, size: 20, total: 9 });
    expect(shown.meta).toBe('project `acme` · read 2m ago');
    expect(shown.paused).toBeUndefined();
  });
});
