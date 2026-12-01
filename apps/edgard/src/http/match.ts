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
export function isRouteName(name: string): name is RouteName {
  return names.has(name);
}

/**
 * Matches the parts of a path to the parts of a route's path, where `:name` takes one part.
 * @param pattern The route's parts.
 * @param parts The request's parts, still encoded.
 * @returns The decoded parameters, or undefined when the parts differ or a parameter does not decode.
 */
export function matchParts(
  pattern: readonly string[],
  parts: readonly string[],
): Readonly<Record<string, string>> | undefined {
  if (pattern.length !== parts.length) return undefined;
  const params: Record<string, string> = {};
  const matched = pattern.every((part, index) => {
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
  return matched ? params : undefined;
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
    if (entry.method !== method) continue;
    const params = matchParts(entry.parts, parts);
    if (params !== undefined && isRouteName(entry.name)) return { name: entry.name, params };
  }
  return undefined;
}
