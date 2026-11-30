import { z } from 'zod';
import type { Fetcher } from '@edgar/core';

const Fixture = z.strictObject({
  status: z.int().min(100).max(599),
  headers: z.record(z.string().max(100), z.string().max(2000)),
  body: z.unknown(),
});

/**
 * Loads a Secret Manager answer from this folder as a response; a text body is sent as is, any other as JSON.
 * @param name The fixture's path without `.json`.
 * @returns The response.
 */
export async function fixture(name: string): Promise<Response> {
  const text = await Bun.file(new URL(`./${name}.json`, import.meta.url)).text();
  const found = Fixture.parse(JSON.parse(text));
  const body = typeof found.body === 'string' ? found.body : JSON.stringify(found.body);
  return new Response(body, { status: found.status, headers: found.headers });
}

/** One request the fake fetcher received. */
interface Sent {
  readonly url: string;
  readonly method: string | undefined;
  readonly redirect: RequestInit['redirect'];
  readonly headers: Headers;
  readonly body: string;
}

/** A fake fetcher that answers each call with the next response, or rejects with the next error. */
export interface Replay {
  readonly fetch: Fetcher;
  readonly sent: Sent[];
}

/**
 * Builds a fake fetcher from a list of answers; a call past the end is a test bug.
 * @param answers The responses or errors, in order.
 * @returns The fetcher and what it received.
 */
export function replay(answers: readonly (Response | Error)[]): Replay {
  const sent: Sent[] = [];
  const queue = [...answers];
  return {
    sent,
    fetch: async (url, init) => {
      sent.push({
        url,
        method: init.method,
        redirect: init.redirect,
        headers: new Headers(init.headers),
        body: typeof init.body === 'string' ? init.body : '',
      });
      const next = queue.shift();
      if (next === undefined) throw new Error(`no answer left for ${url}`);
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

/** The access token every granted exchange hands out; no failure may hold it. */
export const fakeToken = 'ya29.fake-token-never-logged';

/**
 * Builds Google's answer to a granted token exchange.
 * @returns The response.
 */
export function granted(): Response {
  return Response.json({ access_token: fakeToken, expires_in: 3599, token_type: 'Bearer' });
}

/**
 * Generates an RSA key and a service account key file around it, as Google Cloud downloads one.
 * @returns The key file JSON.
 */
export async function serviceAccount(): Promise<string> {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString(
    'base64',
  );
  const lines = der.match(/.{1,64}/g) ?? [];
  const pem = ['-----BEGIN PRIVATE KEY-----', ...lines, '-----END PRIVATE KEY-----', ''].join('\n');
  return JSON.stringify({
    type: 'service_account',
    project_id: 'acme-edgar',
    private_key_id: 'c2d4f6a8b0c2d4f6a8b0c2d4f6a8b0c2d4f6a8b0',
    private_key: pem,
    client_email: 'edgar-secrets@acme-edgar.iam.gserviceaccount.com',
    client_id: '123456789012345678901',
    token_uri: 'https://oauth2.googleapis.com/token',
  });
}
