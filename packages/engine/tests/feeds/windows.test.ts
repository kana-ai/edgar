import { describe, expect, test } from 'bun:test';
import { microUsd, projectId } from '@edgar/core';
import { windowOf, windowRun } from '../../src/feeds/windows';

const schedule = {
  projectId: projectId.parse('01900000-0000-7000-8000-0000000000aa'),
  workflow: { name: 'window.investigate', fingerprint: 'f'.repeat(64) },
  source: 'docker',
  tracker: 'linear',
  everyMinutes: 30,
};

const options = {
  release: 'test-release',
  budget: microUsd.parse(5_000_000),
  deadlineSeconds: 3600,
};

describe('windowOf', () => {
  test.each([
    ['2026-11-28T05:47:12.000Z', 30, '2026-11-28T05:00:00.000Z', '2026-11-28T05:30:00.000Z'],
    ['2026-11-28T05:32:00.000Z', 30, '2026-11-28T05:00:00.000Z', '2026-11-28T05:30:00.000Z'],
    ['2026-11-28T05:31:59.999Z', 30, '2026-11-28T04:30:00.000Z', '2026-11-28T05:00:00.000Z'],
    ['2026-11-28T05:47:12.000Z', 1440, '2026-11-27T00:00:00.000Z', '2026-11-28T00:00:00.000Z'],
  ])(
    'at %s every %i minutes reads the last whole window that ended two minutes before',
    (now, every, since, until) => {
      expect(windowOf(new Date(now), every)).toEqual({ since, until });
    },
  );
});

describe('windowRun', () => {
  test('starts window.investigate in the investigate mode, keyed by the source and the window end', () => {
    const run = windowRun(schedule, { ...options, now: new Date('2026-11-28T05:47:12.000Z') });
    expect(run).toMatchObject({
      projectId: schedule.projectId,
      workflow: schedule.workflow,
      triggerKey: 'investigate:docker:2026-11-28T05:30:00.000Z',
      ticket: null,
      requestedBy: null,
      settings: { mode: 'investigate', tracker: 'linear' },
      input: {
        source: 'docker',
        tracker: 'linear',
        since: '2026-11-28T05:00:00.000Z',
        until: '2026-11-28T05:30:00.000Z',
      },
      actor: { kind: 'engine', id: 'schedule' },
      deadline: new Date('2026-11-28T06:47:12.000Z'),
    });
  });

  test('gives two times in one window the same trigger key, and the next window a new one', () => {
    const keyAt = (now: string) =>
      windowRun(schedule, { ...options, now: new Date(now) }).triggerKey;
    expect(keyAt('2026-11-28T05:33:00.000Z')).toBe(keyAt('2026-11-28T05:59:00.000Z'));
    expect(keyAt('2026-11-28T06:03:00.000Z')).not.toBe(keyAt('2026-11-28T05:59:00.000Z'));
  });
});
