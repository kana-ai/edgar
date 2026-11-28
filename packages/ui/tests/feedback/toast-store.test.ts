import { describe, expect, jest, test } from 'bun:test';
import { createToastStore } from '#ui/feedback/index';

const manualClock = () => {
  let now = 0;
  return {
    wall: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
};

describe('createToastStore', () => {
  test('a toast shown again during its exit outlives the old exit timer', () => {
    jest.useFakeTimers();
    const store = createToastStore(() => 0);
    store.show({ id: 'a', title: 'Saved' });
    store.dismiss('a');
    jest.advanceTimersByTime(150);
    store.show({ id: 'a', title: 'Saved again' });
    store.dismiss('a');
    jest.advanceTimersByTime(60);
    expect(store.getSnapshot().map((toast) => toast.title)).toEqual(['Saved again']);
    jest.advanceTimersByTime(200);
    expect(store.getSnapshot()).toEqual([]);
    jest.useRealTimers();
  });

  test('promise turns one working toast into done in place', async () => {
    const store = createToastStore();
    const result = store.promise(Promise.resolve(3), {
      working: 'Stopping',
      done: (count) => `Stopped ${String(count)} steps`,
      failed: 'Could not stop',
    });
    expect(store.getSnapshot()).toMatchObject([{ kind: 'working', title: 'Stopping' }]);
    expect(await result).toBe(3);
    expect(store.getSnapshot()).toMatchObject([{ kind: 'done', title: 'Stopped 3 steps' }]);
  });

  test('promise shows failed and hands the error back', async () => {
    const store = createToastStore();
    const failure = new Error('offline');
    const result = store.promise(Promise.reject(failure), {
      working: 'Stopping',
      done: 'Stopped',
      failed: (error) => (error instanceof Error ? error.message : 'Failed'),
    });
    const caught = await result.then(
      () => null,
      (error: unknown) => error,
    );
    expect(caught).toBe(failure);
    expect(store.getSnapshot()).toHaveLength(1);
    expect(store.getSnapshot()).toMatchObject([{ kind: 'failed', title: 'offline' }]);
  });

  test('pausing stops the lifetime clock', () => {
    const clock = manualClock();
    const store = createToastStore(clock.wall);
    store.show({ title: 'Saved' });
    clock.advance(1000);
    store.pause();
    clock.advance(60_000);
    expect(store.nextExpiry()).toBe(1400);
    store.resume();
    clock.advance(1400);
    store.dismissExpired();
    expect(store.getSnapshot()[0]?.leaving).toBe(true);
  });

  test('a dismissed toast leaves after its exit', async () => {
    const store = createToastStore();
    const id = store.show({ title: 'Saved' });
    store.dismiss(id);
    expect(store.getSnapshot()[0]?.leaving).toBe(true);
    await Bun.sleep(240);
    expect(store.getSnapshot()).toHaveLength(0);
  });
});
