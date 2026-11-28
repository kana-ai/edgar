import { describe, expect, it } from 'bun:test';
import { Refusal, refusalCodes, refusalStatus } from '../../src/outcome/refusal';

describe('refusals', () => {
  it('gives every refusal code a client error or unavailable status', () => {
    for (const code of refusalCodes) {
      expect([400, 401, 403, 404, 409, 422, 429, 503]).toContain(refusalStatus[code]);
    }
  });

  it('keeps 401 and 403 apart', () => {
    expect(refusalStatus.not_authenticated).toBe(401);
    expect(refusalStatus.not_permitted).toBe(403);
  });

  it('refuses a refusal body with an unknown key', () => {
    expect(Refusal.safeParse({ code: 'conflict', message: 'No.', extra: 1 }).success).toBe(false);
  });

  it('refuses an unknown refusal code', () => {
    expect(Refusal.safeParse({ code: 'teapot', message: 'No.' }).success).toBe(false);
  });
});
