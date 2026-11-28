import { describe, expect, it } from 'bun:test';
import { createLimiter } from '../../src/http/rate';

describe('rate limiter', () => {
  it('refuses the request after the limit in one window and says when to retry', () => {
    let now = 0;
    const limiter = createLimiter({ limit: 2, windowMs: 10_000, now: () => now });
    expect(limiter.take('a').ok).toBe(true);
    expect(limiter.take('a').ok).toBe(true);
    const third = limiter.take('a');
    expect(third.ok ? 0 : third.retryAfterSeconds).toBe(10);
    now = 10_000;
    expect(limiter.take('a').ok).toBe(true);
  });

  it('counts each key on its own', () => {
    const limiter = createLimiter({ limit: 1, windowMs: 1000, now: () => 0 });
    expect(limiter.take('a').ok).toBe(true);
    expect(limiter.take('b').ok).toBe(true);
  });

  it('checks a key without counting it', () => {
    const limiter = createLimiter({ limit: 1, windowMs: 1000, now: () => 0 });
    expect(limiter.check('a').ok).toBe(true);
    expect(limiter.check('a').ok).toBe(true);
    expect(limiter.take('a').ok).toBe(true);
    expect(limiter.check('a')).toEqual({ ok: false, retryAfterSeconds: 1 });
  });
});
