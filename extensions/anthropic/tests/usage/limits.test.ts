import { describe, expect, test } from 'bun:test';
import { limits } from '../../src/usage/limits';

const now = Date.parse('2026-11-28T10:00:00Z');

/**
 * Reads the rest the headers name.
 * @param headers The answer's headers.
 * @returns Milliseconds from now, or none.
 */
const rest = (headers: Record<string, string>) => limits.reset(new Headers(headers), now);

describe('limits', () => {
  test('rests a credential across every model, until the unified reset, else the first per-limit reset', () => {
    expect([
      limits.perModel,
      rest({ 'anthropic-ratelimit-unified-reset': String(now / 1000 + 3600) }),
      rest({ 'anthropic-ratelimit-requests-reset': new Date(now + 7000).toISOString() }),
      rest({ 'anthropic-ratelimit-tokens-reset': new Date(now + 5000).toISOString() }),
      rest({ 'anthropic-ratelimit-tokens-reset': 'soon' }),
      rest({ 'anthropic-ratelimit-unified-reset': String(now / 1000 - 60) }),
    ]).toEqual([false, 3_600_000, 7000, 5000, undefined, undefined]);
  });
});
