import { Buffer } from 'node:buffer';

const iterations = 4096;

const encoder = new TextEncoder();

/**
 * Signs a text with HMAC-SHA-256.
 * @param key The raw key.
 * @param text The text.
 * @returns The signature.
 */
async function hmac(key: ArrayBuffer, text: string): Promise<ArrayBuffer> {
  const imported = await crypto.subtle.importKey(
    'raw',
    key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return crypto.subtle.sign('HMAC', imported, encoder.encode(text));
}

/**
 * Encodes bytes as base64.
 * @param bytes The bytes.
 * @returns The base64 text.
 */
function base64(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): string {
  return Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString(
    'base64',
  );
}

/**
 * Computes the SCRAM-SHA-256 verifier Postgres stores for a password, so the password itself never reaches the server or its log; Postgres applies SASLprep first, which leaves the ASCII passwords Edgar accepts unchanged.
 * @param password The password.
 * @param salt The random salt.
 * @returns The verifier, SCRAM-SHA-256$4096:<salt>$<StoredKey>:<ServerKey>.
 */
export async function scramVerifier(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const salted = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    256,
  );
  const storedKey = await crypto.subtle.digest('SHA-256', await hmac(salted, 'Client Key'));
  const serverKey = await hmac(salted, 'Server Key');
  return `SCRAM-SHA-256$${iterations}:${base64(salt)}$${base64(storedKey)}:${base64(serverKey)}`;
}
