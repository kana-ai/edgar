import { describe, expect, test } from 'bun:test';
import { limits } from '../../src/usage/limits';

/**
 * Reads the rest the headers name.
 * @param headers The answer's headers.
 * @returns Milliseconds from now, or none.
 */
const rest = (headers: Record<string, string>) => limits.reset(new Headers(headers), 0);

describe('limits', () => {
  test('rests a credential on one model, until the reset durations name', () => {
    expect([
      limits.perModel,
      rest({ 'x-ratelimit-reset-requests': '6m0s' }),
      rest({ 'x-ratelimit-reset-tokens': '1.5s' }),
      rest({ 'x-ratelimit-reset-tokens': '20ms' }),
      rest({ 'x-ratelimit-reset-requests': '6 minutes' }),
      rest({}),
    ]).toEqual([true, 360_000, 1500, 20, undefined, undefined]);
  });
});
