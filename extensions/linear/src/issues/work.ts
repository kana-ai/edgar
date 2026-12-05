import type { Viewer } from './shapes';

/** The words that make a mention of Edgar's account a request for work rather than a question. */
const workWords: readonly string[] = [
  'take',
  'pick up',
  'fix',
  'implement',
  'handle',
  'work on',
  'build',
  'change',
  'update',
  'review',
  'address',
  'resolve',
  'refactor',
];

/** A mention of a person in a Linear comment: an @handle, its dotted parts whole, or a link to their profile. */
const personMention = /(?:^|[^\w@])@([\w-]+(?:\.[\w-]+)*)|\/profiles\/([\w-]+(?:\.[\w-]+)*)/g;

/**
 * Escapes text for a regular expression.
 * @param text The text.
 * @returns The escaped text.
 */
function escaped(text: string): string {
  return text.toLowerCase().replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Tells whether a comment mentions the API key's user, as an @handle or a link to its profile, and asks for work with one of the work words.
 * shortcut: a word list, not a classifier; widen the list when people ask in other words.
 * @param body The comment's text.
 * @param viewer The API key's user.
 * @returns True for a request for work.
 */
export function asksForWork(body: string, viewer: Viewer): boolean {
  if (viewer.displayName === undefined) return false;
  const lowered = body.toLowerCase();
  const handle = escaped(viewer.displayName);
  const mention = new RegExp(`(^|[^\\w@])@${handle}(?![\\w-])|/profiles/${handle}(?![\\w-])`);
  return (
    mention.test(lowered) &&
    workWords.some((word) => new RegExp(`\\b${escaped(word)}\\b`).test(lowered))
  );
}

/**
 * Tells whether a comment addresses a person other than the API key's user: it mentions one, as an @handle or a link to their profile.
 * @param body The comment's text.
 * @param viewer The API key's user.
 * @returns True when it mentions another person, or undefined when Linear names no handle for that user, so its own mentions cannot be told apart.
 */
export function addressesOthers(body: string, viewer: Viewer): boolean | undefined {
  const own = viewer.displayName?.toLowerCase();
  if (own === undefined) return undefined;
  return [...body.toLowerCase().matchAll(personMention)].some(
    (match) => (match[1] ?? match[2]) !== own,
  );
}
