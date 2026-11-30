import { describe, expect, test } from 'bun:test';
import { keyedCall, type KeyedOptions } from '../../src/index';

/**
 * A call that answers once it is let go.
 * @param value What it answers.
 * @returns The call, and the function that lets it answer.
 */
function held<T>(value: T): { readonly call: Promise<T>; readonly answer: () => void } {
  const gate = Promise.withResolvers<void>();
  return { call: gate.promise.then(() => value), answer: () => gate.resolve() };
}

/**
 * Starts a call under a key and stops waiting for it at once, so it runs on unsettled.
 * @param key The call's key.
 * @param call The call.
 * @param stopped The stopped outcome and its late handler.
 * @returns What the caller got.
 */
async function outlived<T>(key: string, call: Promise<T>, stopped: KeyedOptions<T>): Promise<T> {
  const controller = new AbortController();
  const pending = keyedCall(key, controller.signal, () => call, stopped);
  controller.abort();
  return pending;
}

describe('keyedCall', () => {
  test('returns the stopped outcome when the call outlives its signal, and tells late once it answers', async () => {
    const key = crypto.randomUUID();
    const first = held('first');
    const late: string[] = [];
    const got = await outlived(key, first.call, {
      outcome: 'stopped',
      late: () => {
        late.push(key);
      },
      busy: () => undefined,
      afterEarlier: true,
    });
    expect(got).toBe('stopped');
    expect(late).toEqual([]);
    first.answer();
    await first.call;
    await Bun.sleep(0);
    expect(late).toEqual([key]);
  });

  test('starts a call under the same key only after the late one settled', async () => {
    const key = crypto.randomUUID();
    const first = held('first');
    const stop = new AbortController();
    const order: string[] = [];
    const stopped = {
      outcome: 'stopped',
      late: () => {
        order.push('late');
      },
      busy: () => undefined,
      afterEarlier: true,
    };
    await outlived(key, first.call, stopped);
    const second = keyedCall(
      key,
      stop.signal,
      async () => {
        order.push('second');
        return 'second';
      },
      stopped,
    );
    await Bun.sleep(5);
    order.push('waiting');
    first.answer();
    expect(await second).toBe('second');
    expect(order).toEqual(['waiting', 'late', 'second']);
  });

  test('gives up without calling when the late call is still running at the signal', async () => {
    const key = crypto.randomUUID();
    const first = held('first');
    const calls: string[] = [];
    const stopped = {
      outcome: 'stopped',
      late: () => undefined,
      busy: () => undefined,
      afterEarlier: true,
    };
    await outlived(key, first.call, stopped);
    const second = await keyedCall(
      key,
      AbortSignal.timeout(10),
      async () => {
        calls.push('second');
        return 'second';
      },
      stopped,
    );
    first.answer();
    expect(second).toBe('stopped');
    expect(calls).toEqual([]);
  });

  test('runs a call at once beside a late one under its key when it need not wait', async () => {
    const key = crypto.randomUUID();
    const first = held('first');
    await outlived(key, first.call, {
      outcome: 'stopped',
      late: () => undefined,
      busy: () => undefined,
      afterEarlier: true,
    });
    const second = await keyedCall(key, new AbortController().signal, async () => 'second', {
      outcome: 'stopped',
      late: () => undefined,
      busy: () => undefined,
      afterEarlier: false,
    });
    expect(second).toBe('second');
    first.answer();
  });

  test('frees the key once the late call settles, even when the late handler throws', async () => {
    const key = crypto.randomUUID();
    const first = held('first');
    await outlived(key, first.call, {
      outcome: 'stopped',
      late: () => {
        throw new Error('late handler broke');
      },
      busy: () => undefined,
      afterEarlier: true,
    });
    first.answer();
    await first.call;
    await Bun.sleep(0);
    const second = await keyedCall(key, AbortSignal.timeout(50), async () => 'second', {
      outcome: 'stopped',
      late: () => undefined,
      busy: () => undefined,
      afterEarlier: true,
    });
    expect(second).toBe('second');
  });

  test('tells busy when it gives up on an earlier call that has not settled', async () => {
    const key = crypto.randomUUID();
    const first = held('first');
    const busy: string[] = [];
    const options = {
      outcome: 'stopped',
      late: () => undefined,
      busy: () => {
        busy.push(key);
      },
      afterEarlier: true,
    };
    await outlived(key, first.call, options);
    const second = await keyedCall(key, AbortSignal.timeout(10), async () => 'second', options);
    first.answer();
    expect(second).toBe('stopped');
    expect(busy).toEqual([key]);
  });

  test('runs calls under other keys at once', async () => {
    const first = held('first');
    const stopped = {
      outcome: 'stopped',
      late: () => undefined,
      busy: () => undefined,
      afterEarlier: true,
    };
    await outlived(crypto.randomUUID(), first.call, stopped);
    const other = keyedCall(
      crypto.randomUUID(),
      new AbortController().signal,
      async () => 'other',
      stopped,
    );
    expect(await other).toBe('other');
    first.answer();
  });
});
