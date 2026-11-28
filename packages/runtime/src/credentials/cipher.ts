import {
  createCipheriv,
  createDecipheriv,
  createSecretKey,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import { err, fromThrowing, ok, problem, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';

const algorithm = 'aes-256-gcm';
const nonceBytes = 12;
const tagBytes = 16;
const keyBytes = 32;

/**
 * Reads the sealing key from EDGAR_SECRET_KEY: 32 bytes in base64, held as a key object that never prints its bytes.
 * @param text The variable's value, if set.
 * @returns The key, `error_credential_key_missing`, or `error_credential_key_invalid` naming the length found.
 */
export function sealingKey(text: string | undefined): Result<KeyObject, Problem> {
  if (text === undefined || text === '')
    return err(problem(errors, 'error_credential_key_missing'));
  const bytes = /^[A-Za-z0-9+/]+={0,2}$/.test(text) ? Buffer.from(text, 'base64') : Buffer.alloc(0);
  return bytes.length === keyBytes
    ? ok(createSecretKey(bytes))
    : err(problem(errors, 'error_credential_key_invalid', { bytes: bytes.length }));
}

/**
 * Seals a credential with AES-256-GCM under a fresh random nonce.
 * @param key The sealing key.
 * @param value The credential.
 * @returns The nonce, the tag and the ciphertext, in that order.
 */
export function seal(key: KeyObject, value: string): Buffer {
  const nonce = randomBytes(nonceBytes);
  const cipher = createCipheriv(algorithm, key, nonce);
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
}

/**
 * Opens a sealed credential; a wrong key or a changed byte fails the tag check.
 * @param key The sealing key.
 * @param sealed The nonce, tag and ciphertext.
 * @param credential The credential's id, for the problem.
 * @returns The credential, or `error_credential_unreadable`.
 */
export function unseal(
  key: KeyObject,
  sealed: Uint8Array,
  credential: string,
): Result<string, Problem> {
  return fromThrowing(
    () => {
      const decipher = createDecipheriv(algorithm, key, sealed.subarray(0, nonceBytes));
      decipher.setAuthTag(sealed.subarray(nonceBytes, nonceBytes + tagBytes));
      const body = sealed.subarray(nonceBytes + tagBytes);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    },
    () => problem(errors, 'error_credential_unreadable', { credential }),
  );
}
