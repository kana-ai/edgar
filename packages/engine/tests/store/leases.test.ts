import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { newLeaseToken, tokenHash } from '../../src/store/leases';

describe('lease tokens', () => {
  test('are 32 random bytes and differ every time', () => {
    const tokens = Array.from({ length: 50 }, () => newLeaseToken());
    expect(new Set(tokens).size).toBe(50);
    expect(tokens.map((token) => Buffer.from(token, 'base64url').length)).toEqual(
      Array.from({ length: 50 }, () => 32),
    );
  });

  test('leave the module only as their 32-byte sha256', () => {
    const token = newLeaseToken();
    const hash = tokenHash(token);
    expect(hash).toEqual(createHash('sha256').update(Buffer.from(token, 'base64url')).digest());
    expect(hash.length).toBe(32);
    expect(hash.toString('base64url')).not.toBe(token);
  });
});
