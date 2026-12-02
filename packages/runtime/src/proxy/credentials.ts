import { err, fromPromise, ok, problem, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';

/** How a credential is sent upstream: an API key, or a subscription: a Claude token from `claude setup-token` or a ChatGPT login from `codex login`. */
export type CredentialKind = 'api_key' | 'subscription';

/** Reads the real credential of an upstream host, from the one environment port. */
export type CredentialLoader = (host: string) => Promise<Result<string, Problem>>;

/** Sends one upstream request with a credential; no kind means an API key, and a ChatGPT login also gives the account it acts for. */
export type Authorized = (
  credential: string,
  kind?: CredentialKind,
  account?: string,
) => Promise<Response>;

/** The real credentials, in memory only; it refuses to serialize or print them. */
export interface CredentialStore {
  readonly use: (
    host: string,
    send: Authorized,
    requestKey?: string,
    model?: string,
  ) => Promise<Result<Response, Problem>>;
  readonly secrets: () => readonly string[];
  readonly toJSON: () => string;
}

/** What a credential store prints in place of itself. */
export const secretMark = '[secret]';

/** The key Node and Bun read a custom inspect function from. */
export const inspectKey = Symbol.for('nodejs.util.inspect.custom');

/**
 * Builds the store: credentials load once per host, a 401 evicts and retries once with a fresh load, a 403 never retries.
 * @param load Reads a host's credential.
 * @returns The store.
 */
export function credentialStore(load: CredentialLoader): CredentialStore {
  const cache = new Map<string, string>();
  const credentialOf = async (host: string): Promise<Result<string, Problem>> => {
    const cached = cache.get(host);
    if (cached !== undefined) return ok(cached);
    const loaded = await load(host);
    if (loaded.ok) cache.set(host, loaded.value);
    return loaded;
  };
  const once = async (host: string, send: Authorized): Promise<Result<Response, Problem>> => {
    const credential = await credentialOf(host);
    if (!credential.ok) return credential;
    const sent = await fromPromise(
      () => send(credential.value),
      (thrown) => thrown,
    );
    return sent.ok ? ok(sent.value) : err(problem(errors, 'error_upstream_unreachable', { host }));
  };
  const store = {
    use: async (host: string, send: Authorized): Promise<Result<Response, Problem>> => {
      const first = await once(host, send);
      if (!first.ok || first.value.status !== 401) return first;
      cache.delete(host);
      return once(host, send);
    },
    secrets: () => [...cache.values()],
    toJSON: () => secretMark,
    [inspectKey]: () => secretMark,
  };
  return store;
}
