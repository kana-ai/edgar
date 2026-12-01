import type { MouseEvent } from 'react';
import type { ScreenContext } from './types';

/**
 * Sets names in a query, an empty value dropping its name.
 * @param query The current query, without its `?`.
 * @param params The names and values to set.
 * @returns The new query with its `?`, or `?` alone when nothing is left.
 */
export const withParams = (query: string, params: Iterable<readonly [string, string]>): string => {
  const merged = new URLSearchParams(query);
  for (const [name, value] of params) {
    if (value === '') merged.delete(name);
    else merged.set(name, value);
  }
  const text = merged.toString();
  return text === '' ? '?' : `?${text}`;
};

/**
 * Resolves a screen link: a `?` link merges its names into the current query; a page or outside link stays as it is.
 * @param href The link as the document gives it.
 * @param query The current query, without its `?`.
 * @returns Where the link goes.
 */
export const resolveHref = (href: string, query: string): string =>
  href.startsWith('?') ? withParams(query, new URLSearchParams(href.slice(1))) : href;

/**
 * Hands a click on an in-app link to the router; an outside link, or a click that asks for a new tab, keeps the browser's own way.
 * @param event The click.
 * @param href The link as the document gives it.
 * @param context The query and the router.
 * @returns Nothing.
 */
export const followLink = (
  event: MouseEvent<HTMLAnchorElement>,
  href: string,
  context: ScreenContext,
): void => {
  if (href.startsWith('https://') || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  event.stopPropagation();
  context.onNavigate(resolveHref(href, context.query));
};
