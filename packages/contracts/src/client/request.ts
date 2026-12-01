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
  let end = origin.length;
  while (origin.endsWith('/', end)) end -= 1;
  const base = origin.slice(0, end);
  const used = new Set<string>();
  const path = route.path
    .split('/')
    .map((part) => {
      if (!part.startsWith(':')) return part;
      used.add(part.slice(1));
      return encodeURIComponent(String(values[part.slice(1)]));
    })
    .join('/');
  const rest = Object.entries(values).filter(
    ([key, value]) => !used.has(key) && value !== undefined,
  );
  if (route.method !== 'GET') {
    return {
      method: route.method,
      url: base + path,
      body: JSON.stringify(Object.fromEntries(rest)),
    };
  }
  const query = new URLSearchParams(
    rest.map(([key, value]): [string, string] => [key, String(value)]),
  ).toString();
  return { method: 'GET', url: base + path + (query === '' ? '' : `?${query}`), body: undefined };
}
