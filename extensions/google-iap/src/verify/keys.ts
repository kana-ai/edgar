import {
  describeThrown,
  err,
  fromPromise,
  fromThrowing,
  ok,
  problem,
  type Fetcher,
  type Problem,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';

/** Where Google publishes the public keys IAP signs its assertions with. */
export const keySetURL = 'https://www.gstatic.com/iap/verify/public_key-jwk';

const maximumBytes = 65_536;
const timeoutMilliseconds = 5_000;
const maximumAgeMilliseconds = 3_600_000;
const refreshCooldownMilliseconds = 30_000;
const staleLimitMilliseconds = 86_400_000;

const KeySetBody = z.object({
  keys: z
    .array(
      z.object({
        kid: z.string().min(1).max(200),
        kty: z.literal('EC'),
        crv: z.literal('P-256'),
        x: z.string().min(1),
        y: z.string().min(1),
      }),
    )
    .min(1)
    .max(50),
});

type Keys = ReadonlyMap<string, CryptoKey>;

/** The IAP public keys by key id, fetched once, kept for an hour and fetched again when an assertion names an unknown key. */
export interface KeySet {
  readonly find: (keyId: string) => Promise<Result<CryptoKey, Problem>>;
}

/** What a key set needs: a fetcher and a clock in milliseconds. */
export interface KeySetOptions {
  readonly fetch: Fetcher;
  readonly now: () => number;
}

/**
 * Builds the failure of a key fetch.
 * @param reason Why the fetch failed, never a token.
 * @returns The problem.
 */
function unavailable(reason: string): Problem {
  return problem(errors, 'error_iap_keys_unavailable', { reason });
}

/**
 * Reads a response body, stopping once it passes the size cap.
 * @param response The response.
 * @returns The body text, or a failure when it is too large or breaks off.
 */
async function boundedText(response: Response): Promise<Result<string, Problem>> {
  const body = response.body;
  if (body === null) return err(unavailable('the body is empty'));
  const chunks: Uint8Array[] = [];
  const read = await fromPromise(
    async () => {
      const reader = body.getReader();
      let size = 0;
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        const chunk: unknown = next.value;
        size += chunk instanceof Uint8Array ? chunk.byteLength : Infinity;
        if (!(chunk instanceof Uint8Array) || size > maximumBytes) {
          await reader.cancel();
          return false;
        }
        chunks.push(chunk);
      }
      return true;
    },
    (thrown) => unavailable(describeThrown(thrown)),
  );
  if (!read.ok) return read;
  if (!read.value) return err(unavailable(`the body is over ${maximumBytes} bytes`));
  return ok(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Parses the key set and imports each key for ES256 verification.
 * @param text The body.
 * @returns The keys by id, or a failure; an empty or unreadable set is never an empty map.
 */
async function importKeys(text: string): Promise<Result<Keys, Problem>> {
  const json = fromThrowing(
    (): unknown => JSON.parse(text),
    () => unavailable('the body is not JSON'),
  );
  if (!json.ok) return json;
  const parsed = KeySetBody.safeParse(json.value);
  if (!parsed.success) return err(unavailable('the body is not a set of P-256 keys'));
  return fromPromise(
    async () =>
      new Map(
        await Promise.all(
          parsed.data.keys.map(
            async (key) =>
              [
                key.kid,
                await crypto.subtle.importKey(
                  'jwk',
                  { kty: key.kty, crv: key.crv, x: key.x, y: key.y },
                  { name: 'ECDSA', namedCurve: 'P-256' },
                  false,
                  ['verify'],
                ),
              ] as const,
          ),
        ),
      ),
    () => unavailable('a key does not import as a P-256 public key'),
  );
}

/**
 * Fetches the key set over https from its one host, with a timeout, a size cap and no redirects.
 * @param fetch The fetcher.
 * @returns The keys by id, or why they could not be fetched.
 */
async function download(fetch: Fetcher): Promise<Result<Keys, Problem>> {
  const response = await fromPromise(
    () => fetch(keySetURL, { redirect: 'error', signal: AbortSignal.timeout(timeoutMilliseconds) }),
    (thrown) => unavailable(describeThrown(thrown)),
  );
  if (!response.ok) return response;
  if (response.value.status !== 200) {
    return err(unavailable(`the key endpoint answered ${response.value.status}`));
  }
  const text = await boundedText(response.value);
  return text.ok ? importKeys(text.value) : text;
}

/**
 * Creates the key set; concurrent lookups share one fetch, any fetch waits 30 seconds after the last attempt, and keys up to 24 hours old are served while fetching fails.
 * @param options The fetcher and the clock.
 * @returns The key set.
 */
export function createKeySet(options: KeySetOptions): KeySet {
  const state: {
    keys: Keys;
    fetchedAt: number;
    attemptedAt: number;
    pending: Promise<Result<Keys, Problem>> | undefined;
  } = { keys: new Map(), fetchedAt: -Infinity, attemptedAt: -Infinity, pending: undefined };
  const refresh = (): Promise<Result<Keys, Problem>> => {
    state.attemptedAt = options.now();
    state.pending = download(options.fetch).then((result) => {
      state.pending = undefined;
      if (result.ok) {
        state.keys = result.value;
        state.fetchedAt = options.now();
      }
      return result;
    });
    return state.pending;
  };
  return {
    find: async (keyId) => {
      const age = (): number => options.now() - state.fetchedAt;
      const known = state.keys.get(keyId);
      if (known !== undefined && age() < maximumAgeMilliseconds) return ok(known);
      const coolingDown = options.now() - state.attemptedAt < refreshCooldownMilliseconds;
      const fetching = state.pending ?? (coolingDown ? undefined : refresh());
      const fetched = fetching === undefined ? undefined : await fetching;
      const usable = state.keys.get(keyId);
      if (usable !== undefined && age() < staleLimitMilliseconds) return ok(usable);
      if (fetched !== undefined && !fetched.ok) return fetched;
      return err(problem(errors, 'error_iap_key_unknown'));
    },
  };
}
