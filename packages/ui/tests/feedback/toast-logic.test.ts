import { describe, expect, test } from 'bun:test';
import {
  expiredIds,
  lifetimeOf,
  markLeaving,
  nextExpiry,
  pauseClock,
  readClock,
  removeLeft,
  resumeClock,
  startClock,
  type Toast,
  upsert,
} from '#ui/feedback/toast-logic';

const one = (overrides: Partial<Toast> = {}): Toast => ({
  id: 'a',
  kind: 'plain',
  title: 'Saved',
  description: undefined,
  action: undefined,
  shownAt: 0,
  leaving: false,
  ...overrides,
});

describe('upsert', () => {
  test('puts a new toast in front', () => {
    const list = upsert([one({ id: 'old' })], { id: 'new', title: 'Hi' }, 5);
    expect(list.map((toast) => toast.id)).toEqual(['new', 'old']);
  });

  test('a known id updates in place, keeps its position and restarts its lifetime', () => {
    const start = upsert(
      upsert([], { id: 'run', kind: 'working', title: 'Stopping' }, 0),
      {
        id: 'other',
        title: 'Other',
      },
      1,
    );
    const list = upsert(start, { id: 'run', kind: 'done', title: 'Stopped' }, 900);
    expect(list).toHaveLength(2);
    expect(list.map((toast) => toast.id)).toEqual(['other', 'run']);
    expect(list[1]).toMatchObject({ kind: 'done', title: 'Stopped', shownAt: 900 });
  });

  test('showing a leaving toast again brings it back', () => {
    const list = upsert(markLeaving([one()], 'a'), { id: 'a', title: 'Again' }, 3);
    expect(list[0]?.leaving).toBe(false);
    expect(removeLeft(list, 'a')).toHaveLength(1);
    expect(removeLeft(markLeaving(list, 'a'), 'a')).toHaveLength(0);
  });
});

describe('lifetimeOf', () => {
  test('2.4s plain, 4s with a description, 6s with an action, none while working', () => {
    const action = { label: 'Undo', onAction: () => undefined };
    expect(lifetimeOf(one())).toBe(2400);
    expect(lifetimeOf(one({ description: 'More' }))).toBe(4000);
    expect(lifetimeOf(one({ description: 'More', action }))).toBe(6000);
    expect(lifetimeOf(one({ kind: 'working', action }))).toBeNull();
  });
});

describe('expiry', () => {
  test('finds expired toasts and the wait until the next one', () => {
    const list = [one({ id: 'a', shownAt: 0 }), one({ id: 'b', shownAt: 1000 })];
    expect(nextExpiry(list, 400)).toBe(2000);
    expect(expiredIds(list, 2400)).toEqual(['a']);
    expect(nextExpiry(list, 2400)).toBe(0);
  });

  test('working and leaving toasts never expire', () => {
    const list = [one({ kind: 'working' }), one({ id: 'b', leaving: true })];
    expect(expiredIds(list, 1e9)).toEqual([]);
    expect(nextExpiry(list, 0)).toBeNull();
  });
});

describe('clock', () => {
  test('stops while paused and runs on from where it stopped', () => {
    const paused = pauseClock(startClock(100), 1100);
    expect(readClock(paused, 9000)).toBe(1000);
    const resumed = resumeClock(paused, 9000);
    expect(readClock(resumed, 9500)).toBe(1500);
    expect(resumeClock(resumed, 9999)).toBe(resumed);
  });
});
