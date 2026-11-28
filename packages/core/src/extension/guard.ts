import { errors } from '../error';
import { fromThrowing } from '../result/capture';
import { problem } from '../result/problem';
import { err } from '../result/value';
import type { Connector, Fetcher, SocketOpener } from './types';

/** An extension fetched a URL it did not declare, or one that is not https: a bug in the extension. */
export class FetchRefused extends Error {
  readonly _tag = 'fetch_refused';
}

/**
 * Tells whether a host is declared: an exact name, or one label under a `*.` name.
 * @param hosts The declared hosts.
 * @param host The host of a URL, with its port when it has one.
 * @returns True when the host is declared.
 */
function declared(hosts: readonly string[], host: string): boolean {
  const dot = host.indexOf('.');
  const parent = `*${host.slice(dot)}`;
  return hosts.some((name) => name === host || (dot > 0 && name === parent));
}

/**
 * Restricts a fetcher to https URLs on the hosts given; redirects come back as responses (or fail when the caller asked for that), never followed.
 * @param hosts The hostnames an extension declares.
 * @param fetch The host's fetcher.
 * @returns A fetcher that rejects with `FetchRefused` for any other URL.
 */
export function guardedFetch(hosts: readonly string[], fetch: Fetcher): Fetcher {
  return async (url, init) => {
    const parsed = URL.parse(url);
    if (parsed === null || parsed.protocol !== 'https:' || !declared(hosts, parsed.host)) {
      throw new FetchRefused(
        `fetch refused: ${parsed?.origin ?? 'not a URL'} is not a declared https host`,
      );
    }
    return fetch(url, { ...init, redirect: init.redirect === 'error' ? 'error' : 'manual' });
  };
}

/**
 * Restricts a websocket opener to wss URLs on the hosts given; the URL often comes from a vendor, so a refusal is a problem, not a throw.
 * @param mountId The mount, for problems.
 * @param hosts The hostnames an extension declares.
 * @param open The host's opener, absent when the host gives none.
 * @returns A connector that refuses any other URL without opening anything.
 */
export function guardedSocket(
  mountId: string,
  hosts: readonly string[],
  open: SocketOpener | undefined,
): Connector {
  const unavailable = () =>
    problem(errors, 'error_extension_socket_unavailable', { mount: mountId });
  return (url, handlers) => {
    if (open === undefined) return err(unavailable());
    const parsed = URL.parse(url);
    if (parsed === null || parsed.protocol !== 'wss:' || !declared(hosts, parsed.host)) {
      const origin = parsed?.origin ?? 'not a URL';
      return err(problem(errors, 'error_extension_socket_refused', { mount: mountId, origin }));
    }
    return fromThrowing(() => open(url, handlers), unavailable);
  };
}
