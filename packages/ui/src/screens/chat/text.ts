import type { Mention } from './types';

export type InlinePart =
  | { readonly kind: 'plain'; readonly text: string }
  | { readonly kind: 'ref'; readonly text: string }
  | { readonly kind: 'bold'; readonly text: string };

/** Splits `ref` and **bold** out of a line; an unclosed mark stays plain text. */
export const parseInline = (text: string): readonly InlinePart[] => {
  const parts: InlinePart[] = [];
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*/g;
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > at) parts.push({ kind: 'plain', text: text.slice(at, match.index) });
    const [, ref, bold] = match;
    if (ref !== undefined) parts.push({ kind: 'ref', text: ref });
    else if (bold !== undefined) parts.push({ kind: 'bold', text: bold });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({ kind: 'plain', text: text.slice(at) });
  return parts;
};

export type CodeTone = 'plain' | 'keyword' | 'string' | 'comment';

const CODE =
  /(\/\/.*$)|(`[^`]*`|'[^']*'|"[^"]*"|\b\d+\b)|\b(export|async|function|const|let|return|await|import|from)\b/gm;

/** Colours a code sample by token: keywords, strings and numbers, comments. */
export const highlightCode = (
  code: string,
): readonly { readonly tone: CodeTone; readonly text: string }[] => {
  const parts: { tone: CodeTone; text: string }[] = [];
  let at = 0;
  for (const match of code.matchAll(CODE)) {
    if (match.index > at) parts.push({ tone: 'plain', text: code.slice(at, match.index) });
    const tone: CodeTone =
      match[1] !== undefined ? 'comment' : match[2] !== undefined ? 'string' : 'keyword';
    parts.push({ tone, text: match[0] });
    at = match.index + match[0].length;
  }
  if (at < code.length) parts.push({ tone: 'plain', text: code.slice(at) });
  return parts;
};

/** The ticket or run being typed after a #, at the end of the draft; undefined when none is. */
export const mentionQuery = (draft: string): string | undefined =>
  /(?:^|\s)#([\w-]*(?:#\d*)?)$/.exec(draft)?.[1];

/** Tickets and runs whose id or title contains the query, ignoring case. */
export const matchMentions = (mentions: readonly Mention[], query: string): readonly Mention[] => {
  const q = query.toLowerCase();
  return mentions.filter(
    (m) => m.id.toLowerCase().includes(q) || m.title.toLowerCase().includes(q),
  );
};

/** Replaces the # being typed with the picked id and a space. */
export const insertMention = (draft: string, id: string): string =>
  draft.replace(/#[\w-]*(?:#\d*)?$/, `#${id} `);

/** A stretch of the draft: plain text, a #mention of a known ticket or run, a # still being typed, or a known name written without #. */
export type DraftPart = {
  readonly kind: 'plain' | 'mention' | 'draft' | 'name';
  readonly text: string;
  readonly start: number;
};

const DRAFT_TOKEN = /(?<!\S)#[\w-]*(?:#\d*)?|(?<![\w#-])[\w-]+(?:#\d+)?/g;

/**
 * Splits a draft into the parts the composer colours, keeping every character, so the parts laid side by side are the draft.
 * @param draft The draft.
 * @param ids The ids the # menu offers.
 * @returns The parts in order; neighbouring plain text is one part.
 */
export const draftParts = (draft: string, ids: ReadonlySet<string>): readonly DraftPart[] => {
  const parts: DraftPart[] = [];
  let at = 0;
  for (const match of draft.matchAll(DRAFT_TOKEN)) {
    const token = match[0];
    const hashed = token.startsWith('#');
    const known = ids.has(hashed ? token.slice(1) : token);
    if (!hashed && !known) continue;
    if (match.index > at)
      parts.push({ kind: 'plain', text: draft.slice(at, match.index), start: at });
    const kind = hashed ? (known ? 'mention' : 'draft') : 'name';
    parts.push({ kind, text: token, start: match.index });
    at = match.index + token.length;
  }
  if (at < draft.length) parts.push({ kind: 'plain', text: draft.slice(at), start: at });
  return parts;
};

/**
 * Finds the #mention that ends right at the caret, which Backspace removes whole.
 * @param draft The draft.
 * @param caret Where the caret is, with nothing selected.
 * @param ids The ids the # menu offers.
 * @returns Where the mention starts and ends, or undefined when the caret is not at the end of one.
 */
export const mentionBefore = (
  draft: string,
  caret: number,
  ids: ReadonlySet<string>,
): { readonly start: number; readonly end: number } | undefined => {
  const part = draftParts(draft, ids).find(
    (candidate) =>
      candidate.kind === 'mention' && candidate.start + candidate.text.length === caret,
  );
  return part === undefined ? undefined : { start: part.start, end: caret };
};

/** Whole cents across a cost table. */
export const totalCents = (rows: readonly { readonly cents: number }[]): number =>
  rows.reduce((sum, row) => sum + row.cents, 0);
