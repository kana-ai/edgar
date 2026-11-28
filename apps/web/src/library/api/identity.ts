/** The header Google IAP signs each request's identity into; the only identity edgard reads. */
export const assertionHeader = 'x-goog-iap-jwt-assertion';

/**
 * Wraps fetch so every call to edgard carries the IAP assertion the page request came with, and nothing else of it; live data is never cached.
 * @param incoming The page request's headers.
 * @param inner The fetch that sends.
 * @returns The forwarding fetch.
 */
export function forwarding(incoming: Pick<Headers, 'get'>, inner: typeof fetch): typeof fetch {
  const assertion = incoming.get(assertionHeader);
  const send = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    if (assertion !== null) headers.set(assertionHeader, assertion);
    return inner(input, { ...init, headers, cache: 'no-store' });
  };
  return Object.assign(send, { preconnect: inner.preconnect });
}
