import { describe, expect, test } from 'bun:test';
import { seal, sealingKey, unseal } from '../../src/credentials/cipher';

const sentinel = 'sentinel-member-key-41c2';
const keyText = Buffer.alloc(32, 3).toString('base64');

/**
 * Reads a key that a test needs to be valid.
 * @param text The key text.
 * @returns The key.
 */
function keyOf(text: string) {
  const key = sealingKey(text);
  if (!key.ok) throw new Error('the test key does not parse');
  return key.value;
}

describe('sealingKey', () => {
  test('refuses a missing key', () => {
    expect(sealingKey(undefined)).toMatchObject({
      ok: false,
      error: { code: 'error_credential_key_missing' },
    });
    expect(sealingKey('')).toMatchObject({
      ok: false,
      error: { code: 'error_credential_key_missing' },
    });
  });

  test('refuses a key of the wrong length, naming the length found', () => {
    const results = [
      sealingKey(Buffer.alloc(16, 1).toString('base64')),
      sealingKey('not base64 at all!'),
    ];
    expect(
      results.map((result) => (result.ok ? 'ok' : `${result.error.code}: ${result.error.message}`)),
    ).toEqual([
      'error_credential_key_invalid: EDGAR_SECRET_KEY holds 16 bytes; it must hold exactly 32, in base64.',
      'error_credential_key_invalid: EDGAR_SECRET_KEY holds 0 bytes; it must hold exactly 32, in base64.',
    ]);
  });

  test('accepts 32 bytes in base64 and never prints them', () => {
    const key = keyOf(keyText);
    expect(Bun.inspect(key)).not.toContain(keyText);
  });
});

describe('seal and unseal', () => {
  test('a sealed value opens with the same key and never holds the value in clear', () => {
    const key = keyOf(keyText);
    const sealed = seal(key, sentinel);
    expect(sealed.toString('utf8')).not.toContain(sentinel);
    expect(unseal(key, sealed, 'c1')).toEqual({ ok: true, value: sentinel });
  });

  test('the same value seals differently each time', () => {
    const key = keyOf(keyText);
    expect(seal(key, sentinel).equals(seal(key, sentinel))).toBe(false);
  });

  test('another key, a changed byte or a cut value fails to decrypt', () => {
    const key = keyOf(keyText);
    const sealed = seal(key, sentinel);
    const other = keyOf(Buffer.alloc(32, 4).toString('base64'));
    const changed = Buffer.from(sealed);
    changed[changed.length - 1] = (changed.at(-1) ?? 0) ^ 1;
    const failures = [
      unseal(other, sealed, 'c1'),
      unseal(key, changed, 'c1'),
      unseal(key, sealed.subarray(0, 20), 'c1'),
    ];
    expect(failures.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'error_credential_unreadable',
      'error_credential_unreadable',
      'error_credential_unreadable',
    ]);
  });
});
