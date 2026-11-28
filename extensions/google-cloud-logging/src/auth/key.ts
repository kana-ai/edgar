import { fromPromise, fromThrowing, ok, err, type Result, type Secret } from '@edgar/core';
import { z } from 'zod';

/** The parts of a service account key the token exchange needs; the private key stays a CryptoKey that cannot be exported. */
export interface ServiceKey {
  readonly email: string;
  readonly keyId: string | undefined;
  readonly signer: CryptoKey;
}

const Key = z.object({
  type: z.literal('service_account'),
  client_email: z.email().max(320),
  private_key_id: z.string().max(200).optional(),
  private_key: z.string().min(100).max(16_000),
});

const pemBody = /-----BEGIN PRIVATE KEY-----([A-Za-z0-9+/=\s\\n]+)-----END PRIVATE KEY-----/;

/**
 * Reads a service account key from its JSON and imports its PKCS#8 private key for RS256 signing.
 * @param credentials The JSON key file, as a secret.
 * @returns The key, or why it cannot be used, naming no part of it.
 */
export async function readKey(credentials: Secret): Promise<Result<ServiceKey, string>> {
  const json = fromThrowing(
    (): unknown => JSON.parse(credentials.reveal()),
    () => undefined,
  );
  const parsed = Key.safeParse(json.ok ? json.value : undefined);
  if (!parsed.success) return err('the JSON is not a service account key');
  const body = pemBody.exec(parsed.data.private_key)?.[1];
  if (body === undefined) return err('the private key is not a PKCS#8 PEM');
  const der = Buffer.from(body.replaceAll('\\n', '').replace(/\s+/g, ''), 'base64');
  const signer = await fromPromise(
    () =>
      crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, [
        'sign',
      ]),
    () => 'the private key does not import as an RSA key',
  );
  if (!signer.ok) return signer;
  return ok({
    email: parsed.data.client_email,
    keyId: parsed.data.private_key_id,
    signer: signer.value,
  });
}
