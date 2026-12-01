import { answerWords } from '@edgar/engine';

/** The plain words that approve a fix, as `answerWords` folds them. */
const approving: ReadonlySet<string> = new Set([
  'fix it',
  'fix',
  'yes',
  'do it',
  'go ahead',
  'apply',
  'ok',
]);

/** The plain words that leave a finding as it is, as `answerWords` folds them. */
const leaving: ReadonlySet<string> = new Set(['skip', 'no', 'leave it']);

/** What a plain-words answer says: approve or leave, the findings it names, or none for the finding or findings it answers about. */
export interface PlainAnswer {
  readonly kind: 'approve' | 'leave';
  readonly ids?: readonly string[];
}

/**
 * Reads finding ids from words, each matched to a posted finding whatever its case, with `and` read as a separator.
 * @param words The words, such as "F1 F3", "f1, f3" or "f1 and f3", as `answerWords` folds them.
 * @param ids The posted findings' ids.
 * @returns The matched ids, or nothing when there is no word or a word names no finding.
 */
export function idsIn(words: string, ids: readonly string[]): readonly string[] | undefined {
  const split = words.split(/[\s,]+/).filter((word) => word !== '' && word !== 'and');
  const matched = split.map((word) => ids.find((id) => id.toLowerCase() === word.toLowerCase()));
  const found = matched.filter((id) => id !== undefined);
  return split.length === 0 || found.length < split.length ? undefined : [...new Set(found)];
}

/**
 * Reads a plain-words answer from the first line of a reply, with no model: a word that approves, such as "fix it", "yes" or "go ahead", or one that leaves, such as "skip", "no" or "leave it", alone; or `only` before finding ids, which approves those, and `not` or `skip` before them, which leaves those. Case, marks and @handles are read past.
 * @param line The reply's first line.
 * @param ids The posted findings' ids.
 * @returns What it says, or undefined when it is not plain words.
 */
export function plainAnswer(line: string, ids: readonly string[]): PlainAnswer | undefined {
  const words = answerWords(line);
  if (approving.has(words)) return { kind: 'approve' };
  if (leaving.has(words)) return { kind: 'leave' };
  const [first = '', ...rest] = words.split(' ');
  const named = idsIn(rest.join(' '), ids);
  if (named === undefined) return undefined;
  if (first === 'only') return { kind: 'approve', ids: named };
  return first === 'not' || first === 'skip' ? { kind: 'leave', ids: named } : undefined;
}
