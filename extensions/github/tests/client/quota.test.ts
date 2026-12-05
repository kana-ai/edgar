import { describe, expect, test } from 'bun:test';
import type { LogFields, Logger } from '@edgar/core';
import { quotaGate, quotaMeter, reserveShare, resourceOf } from '../../src/client/quota';

/**
 * The rate-limit headers of an answer with this much of a 5000-call limit left.
 * @param remaining The calls left.
 * @param reset When the limit resets, in seconds since the epoch.
 * @returns The headers.
 */
function limited(remaining: number | string, reset: number | string = 1796418000): Headers {
  return new Headers({
    'x-ratelimit-limit': '5000',
    'x-ratelimit-remaining': String(remaining),
    'x-ratelimit-reset': String(reset),
    'x-ratelimit-resource': 'core',
  });
}

/**
 * A meter with the lines it logged.
 * @returns The meter and the warnings.
 */
function meterOf() {
  const warned: { readonly message: string; readonly fields: LogFields | undefined }[] = [];
  const log: Logger = {
    info: () => undefined,
    warn: (message, fields) => {
      warned.push({ message, fields });
    },
    error: () => undefined,
  };
  return { meter: quotaMeter(log, 'github', new Map()), warned };
}

describe('quotaMeter', () => {
  test('logs once per mark crossed in a window, naming what is left and the operations that used it most', () => {
    const { meter, warned } = meterOf();
    meter('pulls.get', limited(4000));
    meter('pulls.get', limited(2400));
    meter('graphql.commit', limited(2300));
    meter('pulls.get', limited(900));
    meter('pulls.get', limited(0));
    expect(warned.map((line) => line.fields?.remaining)).toEqual([2400, 900, 0]);
    expect(warned[1]).toEqual({
      message: 'github quota low',
      fields: {
        mount: 'github',
        resource: 'core',
        remaining: 900,
        limit: 5000,
        resetsAt: '2026-12-04T21:00:00.000Z',
        calls: 'pulls.get x3, graphql.commit x1',
      },
    });
  });

  test('starts counting again in a newer window, and skips an answer from an older one', () => {
    const { meter, warned } = meterOf();
    meter('pulls.get', limited(2000));
    meter('refs.get', limited(2000, 1796421600));
    meter('pulls.get', limited(10, 1796418000));
    meter('refs.get', limited(10, 1796421600));
    expect(warned.map((line) => line.fields?.calls)).toEqual([
      'pulls.get x1',
      'refs.get x1',
      'refs.get x2',
    ]);
  });

  test.each([
    ['no rate-limit headers', new Headers()],
    [
      'no remaining count',
      new Headers({ 'x-ratelimit-limit': '5000', 'x-ratelimit-reset': '1796418000' }),
    ],
    ['a reset that is not a number', limited(0, 'soon')],
    ['a reset past any date', limited(0, '100000000000000')],
    ['a remaining count that is not whole', limited('1.5')],
  ])('counts nothing for an answer with %s', (_name, headers) => {
    const { meter, warned } = meterOf();
    meter('pulls.get', headers);
    expect(warned).toEqual([]);
  });
});

describe('quotaGate', () => {
  const reset = 1796418000;
  const before = reset * 1000 - 60_000;

  /**
   * A gate over windows one meter filled from answers with these counts left.
   * @param left The calls left each answer reported, in order.
   * @param now The clock, in milliseconds since the epoch.
   * @returns The gate.
   */
  function gateAfter(left: readonly number[], now: number) {
    const windows = new Map();
    const meter = quotaMeter(
      { info: () => undefined, warn: () => undefined, error: () => undefined },
      'acme-github',
      windows,
    );
    for (const remaining of left) meter('pulls.get', limited(remaining, reset));
    return quotaGate(windows, () => now);
  }

  test('keeps a tenth of the hour for steps: refuses background calls at the reserve until the reset, and lets steps use it', () => {
    const atReserve = gateAfter([5000 * reserveShare], before);
    const aboveReserve = gateAfter([5000 * reserveShare + 1], before);
    expect(reserveShare).toBe(0.1);
    expect([atReserve('core', true), atReserve('core', false)]).toEqual([
      new Date(reset * 1000),
      undefined,
    ]);
    expect(aboveReserve('core', true)).toBeUndefined();
  });

  test('refuses every call once nothing is left, until the window resets', () => {
    expect(gateAfter([0], before)('core', false)).toEqual(new Date(reset * 1000));
    expect(gateAfter([0], reset * 1000)('core', true)).toBeUndefined();
  });

  test('keeps the fewest calls left in a window, so a slower answer that reports more opens nothing', () => {
    expect(gateAfter([0, 3000], before)('core', false)).toEqual(new Date(reset * 1000));
  });

  test('refuses nothing on a resource no answer reported yet', () => {
    expect(gateAfter([0], before)('graphql', false)).toBeUndefined();
  });

  test.each([
    ['/graphql', 'graphql'],
    ['/search/code?q=acme', 'code_search'],
    ['/search/issues?q=acme', 'search'],
    ['/repos/acme/app/pulls/1', 'core'],
  ])('counts a call to %s against %s', (path, resource) => {
    expect(resourceOf(path)).toBe(resource);
  });
});
