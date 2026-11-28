import { routes, type RouteName } from '@edgar/contracts';
import { fromThrowing } from '@edgar/core';

/** A request matched to its route, with the path parameters decoded once. */
export interface RouteMatch {
  readonly name: RouteName;
  readonly params: Readonly<Record<string, string>>;
}

const table = Object.entries(routes).map(([name, route]) => ({
  name,
  method: route.method,
  parts: route.path.split('/').slice(1),
}));

const names = new Set<string>(Object.keys(routes));

/**
 * Tells whether a string names a route.
 * @param name The candidate.
 * @returns True for a route name.
 */
function isRouteName(name: string): name is RouteName {
  return names.has(name);
}

/**
 * Matches a method and path to a route of the table.
 * @param method The HTTP method.
 * @param path The URL path, still encoded.
 * @returns The route and its parameters, or undefined when no route matches or a parameter does not decode.
 */
export function matchRoute(method: string, path: string): RouteMatch | undefined {
  const parts = path.split('/').slice(1);
  for (const entry of table) {
    if (entry.method !== method || entry.parts.length !== parts.length) continue;
    const params: Record<string, string> = {};
    const matched = entry.parts.every((part, index) => {
      const actual = parts[index] ?? '';
      if (!part.startsWith(':')) return part === actual;
      const decoded = fromThrowing(
        () => decodeURIComponent(actual),
        () => undefined,
      );
      if (!decoded.ok || decoded.value === '') return false;
      params[part.slice(1)] = decoded.value;
      return true;
    });
    if (matched && isRouteName(entry.name)) return { name: entry.name, params };
  }
  return undefined;
}
