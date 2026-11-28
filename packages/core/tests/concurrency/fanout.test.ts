import { describe, expect, test } from 'bun:test';
import { err, fanOut, ok } from '../../src/index';

const open = { signal: new AbortController().signal, timeoutMilliseconds: 5000 };

/**
 * Lets other tasks run for a few turns of the microtask queue.
 * @param turns How many turns to give away.
 * @returns Nothing, after the turns.
 */
async function yieldTurns(turns: number): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
}

/**
 * Waits until a signal aborts.
 * @param signal The signal to watch.
 * @returns Nothing, once the signal has aborted.
 */
function untilAborted(signal: AbortSignal): Promise<void> {
  return signal.aborted
    ? Promise.resolve()
    : new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
}

describe('fanOut', () => {
  test('never runs more tasks than the limit and keeps item order', async () => {
    const counter = { active: 0, highest: 0 };
    const items = Array.from({ length: 20 }, (_unused, index) => index);
    const result = await fanOut(items, { ...open, limit: 3 }, async (item) => {
      counter.active += 1;
      counter.highest = Math.max(counter.highest, counter.active);
      await yieldTurns(1 + (item % 4));
      counter.active -= 1;
      return ok(item * 2);
    });
    expect(result).toEqual(ok(items.map((item) => item * 2)));
    expect(counter.highest).toBe(3);
  });

  test('aborts the siblings on the first failure and waits for every started task', async () => {
    const seen = { started: 0, settled: 0 };
    const result = await fanOut(
      Array.from({ length: 10 }, (_unused, index) => index),
      { ...open, limit: 3 },
      async (item, _index, signal) => {
        seen.started += 1;
        await (item === 1 ? yieldTurns(2) : untilAborted(signal));
        seen.settled += 1;
        return item === 1 ? err('error_first') : err('error_stopped');
      },
    );
    expect(result).toEqual(err({ code: 'failed', first: 'error_first', alsoFailed: 2 }));
    expect(seen).toEqual({ started: 3, settled: 3 });
  });

  test('gives timed_out when the overall timeout passes', async () => {
    const result = await fanOut(
      [1, 2],
      { ...open, limit: 2, timeoutMilliseconds: 5 },
      async (_item, _index, signal) => {
        await untilAborted(signal);
        return err('error_stopped');
      },
    );
    expect(result).toEqual(err({ code: 'timed_out' }));
  });

  test("gives cancelled when the caller's signal aborts", async () => {
    const caller = new AbortController();
    const result = await fanOut(
      [1, 2, 3],
      { limit: 2, signal: caller.signal, timeoutMilliseconds: 5000 },
      async (_item, _index, signal) => {
        caller.abort();
        await untilAborted(signal);
        return err('error_stopped');
      },
    );
    expect(result).toEqual(err({ code: 'cancelled' }));
  });

  test('settles every started task before it rethrows a task that threw', async () => {
    const seen = { settled: 0 };
    const running = fanOut([0, 1], { ...open, limit: 2 }, async (item, _index, signal) => {
      await (item === 0 ? Promise.reject(new Error('task bug')) : untilAborted(signal));
      seen.settled += 1;
      return ok(item);
    });
    const outcome = await running.then(
      () => 'resolved',
      (reason: unknown) => reason,
    );
    expect(outcome).toBeInstanceOf(Error);
    expect(seen.settled).toBe(1);
  });

  test('returns an empty list for no items', async () => {
    expect(await fanOut([], { ...open, limit: 4 }, async () => ok(1))).toEqual(ok([]));
  });

  test.each([0, 17, 1.5])('throws on a limit of %p, which is a bug', (limit) => {
    expect(() => fanOut([1], { ...open, limit }, async () => ok(1))).toThrow();
  });
});
