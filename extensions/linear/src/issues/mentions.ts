import { commentProse } from '@edgar/core';
import type { Viewer } from './shapes';
import { escaped } from './work';

/** A Linear handle or profile name, its dotted parts whole. */
const name = String.raw`[\w-]+(?:\.[\w-]+)*`;

/** A mention of a person that opens a comment: an @handle, or a link to their profile, bare or as a markdown link. */
const opening = new RegExp(
  String.raw`^(?:\[[^\]\n]*\]\()?(?:https?://linear\.app/[\w-]+/profiles/(${name})|@(${name}))`,
);

/**
 * Tells whether a comment's words mention the API key's user, as an @handle or a link to its profile, code and quotes aside.
 * @param body The comment's text.
 * @param viewer The API key's user.
 * @returns True when they do; false when Linear names no handle for that user.
 */
export function mentionsEdgar(body: string, viewer: Viewer): boolean {
  if (viewer.displayName === undefined) return false;
  const handle = escaped(viewer.displayName);
  const mention = new RegExp(`(^|[^\\w@])@${handle}(?![\\w-])|/profiles/${handle}(?![\\w-])`);
  return mention.test(commentProse(body).toLowerCase());
}

/**
 * Tells whether a comment addresses a person other than the API key's user: its words, code and quotes aside, open with a mention of one, and never mention that user.
 * @param body The comment's text.
 * @param viewer The API key's user.
 * @returns True when it addresses another person, or undefined when Linear names no handle for that user, so its own mentions cannot be told apart.
 */
export function addressesOthers(body: string, viewer: Viewer): boolean | undefined {
  const own = viewer.displayName?.toLowerCase();
  if (own === undefined) return undefined;
  const found = opening.exec(commentProse(body).trimStart().toLowerCase());
  const named = found?.[1] ?? found?.[2];
  return named !== undefined && named !== own && !mentionsEdgar(body, viewer);
}
