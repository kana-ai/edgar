import { routes, type RouteName } from '../routes/table';

/** A request ready to send: method, full URL, and the JSON body of a write. */
export interface PreparedRequest {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly url: string;
  readonly body: string | undefined;
}

/**
 * Builds the request for one route: path parameters go into the path, the rest into the query of a GET or the JSON body of any other method.
 * @param origin Where edgard answers, such as `https://edgar.example.com`; a trailing slash is ignored.
 * @param name The route.
 * @param values The route's input, already parsed.
 * @returns The request to send.
 */
export function requestOf(
  origin: string,
  name: RouteName,
  values: Readonly<Record<string, unknown>>,
): PreparedRequest {
  const route = routes[name];
  const used = new Set<string>();
  const path = route.path
    .split('/')
    .map((part) => {
      if (!part.startsWith(':')) return part;
      used.add(part.slice(1));
      return encodeURIComponent(String(values[part.slice(1)]));
    })
    .join('/');
  const rest = Object.entries(values).filter(([key]) => !used.has(key));
  return prepared(origin, route.method, path, Object.fromEntries(rest));
}

/**
 * Builds the request for a route an extension mounts under `/v1/x/<mountId>`: each part of its path is encoded, the input goes into the query of a GET or the JSON body of a POST.
 * @param origin Where edgard answers; a trailing slash is ignored.
 * @param method GET or POST.
 * @param mountId The mount.
 * @param path The route's path with its values in place, starting with `/`.
 * @param values The input.
 * @returns The request to send.
 */
export function extensionRequestOf(
  origin: string,
  method: 'GET' | 'POST',
  mountId: string,
  path: string,
  values: Readonly<Record<string, unknown>>,
): PreparedRequest {
  const parts = path.split('/').slice(1).map(encodeURIComponent);
  return prepared(
    origin,
    method,
    ['', 'v1', 'x', encodeURIComponent(mountId), ...parts].join('/'),
    values,
  );
}

/**
 * Tells whether an extension address stays inside its mount: a lowercase slug for the mount, and a path from `/` with no `.` or `..` part, which a URL would resolve to a core route.
 * @param mountId The mount.
 * @param path The route's path.
 * @returns True when the address may be sent.
 */
export function insideMount(mountId: string, path: string): boolean {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(mountId) || !path.startsWith('/')) return false;
  return path
    .split('/')
    .slice(1)
    .every((part) => part !== '.' && part !== '..');
}

/**
 * Puts a path and its input on an origin: the query of a GET, the JSON body of any other method; undefined values stay out.
 * @param origin Where edgard answers; a trailing slash is ignored.
 * @param method The method.
 * @param path The encoded path.
 * @param values The input left after the path.
 * @returns The request to send.
 */
function prepared(
  origin: string,
  method: PreparedRequest['method'],
  path: string,
  values: Readonly<Record<string, unknown>>,
): PreparedRequest {
  let end = origin.length;
  while (origin.endsWith('/', end)) end -= 1;
  const base = origin.slice(0, end);
  const rest = Object.entries(values).filter(([, value]) => value !== undefined);
  if (method !== 'GET') {
    return { method, url: base + path, body: JSON.stringify(Object.fromEntries(rest)) };
  }
  const query = new URLSearchParams(
    rest.map(([key, value]): [string, string] => [key, String(value)]),
  ).toString();
  return { method: 'GET', url: base + path + (query === '' ? '' : `?${query}`), body: undefined };
}
