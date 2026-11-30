import {
  err,
  fromThrowing,
  ok,
  problem,
  Secret,
  type Fetcher,
  type ProviderError,
  type Result,
  type SecretStore,
} from '@edgar/core';
import { tokenSource } from '@edgar/extension-google-cloud-logging';
import { z } from 'zod';
import { badAnswer, provider, refusedHere, type Call } from '../client/mapping';
import { get, type Answer } from '../client/rest';
import { errors } from '../error';
import { accessUrl } from './name';

/** What the store reads with: the guarded fetcher, the service account key and the clock. */
export interface ManagerContext {
  readonly fetch: Fetcher;
  readonly credentials: Secret;
  readonly now: () => number;
}

/** Secret Manager has no narrower scope; IAM on each secret limits what the token reads. */
const cloudPlatformScope = 'https://www.googleapis.com/auth/cloud-platform';

const maximumBytes = 65_536;

/** The most bytes of an answer read: room for a 64 KiB value in base64 and its JSON around it. */
const budget = 131_072;

const Accessed = z.object({ payload: z.object({ data: z.base64() }) });

/**
 * Refuses a value Google returned as unusable, naming why and never the value.
 * @param call The call it answers.
 * @param reason Why, such as `empty`.
 * @returns The failure.
 */
function unusable(call: Call, reason: string): Result<never, ProviderError> {
  const found = problem(errors, 'error_google_secret_value_invalid', { reason });
  return err(refusedHere(found, call, 'bad_answer'));
}

/**
 * Reads the value out of an access answer: base64 UTF-8, with one trailing line ending dropped.
 * @param call The call it answers.
 * @param answer The answer.
 * @returns The value, or a failure that never holds it.
 */
function valueOf(call: Call, answer: Answer): Result<Secret, ProviderError> {
  if (answer.cut) return unusable(call, 'over 64 KiB');
  const accessed = Accessed.safeParse(answer.json);
  if (!accessed.success)
    return err(
      badAnswer(
        call,
        accessed.error.issues.map((issue) => issue.path.join('.')),
      ),
    );
  const bytes = Buffer.from(accessed.data.payload.data, 'base64');
  const decoded = fromThrowing(
    () => new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    () => undefined,
  );
  if (!decoded.ok) return unusable(call, 'not UTF-8 text');
  const value = decoded.value.replace(/\r?\n$/, '');
  if (value === '') return unusable(call, 'empty');
  if (Buffer.byteLength(value, 'utf8') > maximumBytes) return unusable(call, 'over 64 KiB');
  return ok(new Secret(value));
}

/**
 * Builds the secret store over Secret Manager. Each read checks the name first, asks Google for a new token, and keeps neither the token nor the value after it returns.
 * @param context The fetcher, the service account key and the clock.
 * @returns The store.
 */
export function secretManager(context: ManagerContext): SecretStore {
  return {
    provider,
    read: async (name, signal) => {
      const url = accessUrl(name);
      if (url === undefined) {
        const found = problem(errors, 'error_google_secret_name_invalid');
        return err(
          refusedHere(found, { operation: 'secret.access', target: undefined }, 'not_sent'),
        );
      }
      const call: Call = { operation: 'secret.access', target: name };
      const tokens = tokenSource(
        context.credentials,
        context.fetch,
        context.now,
        cloudPlatformScope,
      );
      const token = await tokens.token(signal);
      if (!token.ok) return token;
      const headers = {
        accept: 'application/json',
        authorization: `Bearer ${token.value.reveal()}`,
      };
      const answer = await get({ ...call, fetch: context.fetch, url, headers, budget }, signal);
      if (!answer.ok) return answer;
      return valueOf(call, answer.value);
    },
  };
}
