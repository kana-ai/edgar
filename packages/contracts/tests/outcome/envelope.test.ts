import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { accepted, outcomeOf, refused, toConfirmation } from '../../src/outcome/envelope';

describe('outcome envelope', () => {
  it('parses an accepted value through its schema', () => {
    const schema = outcomeOf(z.strictObject({ count: z.number() }));
    expect(schema.parse(accepted({ count: 2 }))).toEqual({ ok: true, value: { count: 2 } });
  });

  it('parses a refusal', () => {
    const schema = outcomeOf(z.strictObject({ count: z.number() }));
    const result = schema.parse(refused('stale', 'The run changed. Reload it.'));
    expect(result.ok ? 'accepted' : result.error.code).toBe('stale');
  });

  it('refuses an accepted value that breaks its schema', () => {
    const schema = outcomeOf(z.strictObject({ count: z.number() }));
    expect(schema.safeParse({ ok: true, value: { count: 'two' } }).success).toBe(false);
  });

  it('turns a refusal into the confirmation dialog shape', () => {
    expect(toConfirmation(refused('conflict', 'This run already succeeded.'))).toEqual({
      ok: false,
      message: 'This run already succeeded.',
    });
    expect(toConfirmation(accepted(null))).toEqual({ ok: true });
  });
});
