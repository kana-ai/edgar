import type { QuestionPart } from '@edgar/ui/screens';

/** A question as the answer screen shows it: what it asks, and what it explains under that. */
export type AskedParts = { readonly text: string; readonly context: readonly QuestionPart[] };

const fence = /```[^\n]*\n([\s\S]*?)\n?```/g;

const sentenceBreak = /(?<=[.?!])\s+(?=\S)/;

/** The sentences a flow question ends with to say where to answer, today's, the ones stored questions still carry, and an older one as Slack linked it to the run's page; on the answer screen they say nothing. */
const answerHere =
  /^(?:Answer wherever I asked this; I use the first answer\.|Reply on the card, or answer in (?:Edgar|EDGAR)'s web app\.|Answer in Edgar's web app\.|Reply on the card, or <[^|>]+\|answer in EDGAR's web app>\.)$/;

const paragraphsOf = (text: string) =>
  text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .filter((paragraph) => paragraph !== '' && !answerHere.test(paragraph));

/**
 * Cuts a prompt into paragraphs and fenced logs; the paragraph ending in a colon right above a log names it.
 * @param prompt The prompt as the run asked it.
 * @returns The parts in order.
 */
const partsOf = (prompt: string): QuestionPart[] => {
  const parts: QuestionPart[] = [];
  let from = 0;
  for (const match of prompt.matchAll(fence)) {
    const before = paragraphsOf(prompt.slice(from, match.index));
    const last = before.at(-1);
    const named = last?.endsWith(':') === true;
    for (const text of named ? before.slice(0, -1) : before) parts.push({ kind: 'prose', text });
    const label = named && last !== undefined ? last.slice(0, -1) : 'Output';
    parts.push({ kind: 'code', label, lines: match[1] ?? '' });
    from = match.index + match[0].length;
  }
  for (const text of paragraphsOf(prompt.slice(from))) parts.push({ kind: 'prose', text });
  return parts;
};

/**
 * Splits a run's prompt into the question it asks, one short line, and what it explains: the other sentences, and each log in its own well.
 * The asked line is the last sentence of the first paragraph that ends in a question mark, else the first sentence.
 * @param prompt The prompt as the run asked it.
 * @returns The question and its context.
 */
export function askedOf(prompt: string): AskedParts {
  const parts = partsOf(prompt);
  const first = parts[0];
  if (first?.kind !== 'prose') return { text: 'How should this run go on?', context: parts };
  const sentences = first.text
    .split(sentenceBreak)
    .filter((sentence) => !answerHere.test(sentence));
  const asked = sentences.findLastIndex((sentence) => sentence.endsWith('?'));
  const at = asked === -1 ? 0 : asked;
  const rest = sentences.filter((_, i) => i !== at).join(' ');
  return {
    text: sentences[at] ?? first.text,
    context: rest === '' ? parts.slice(1) : [{ kind: 'prose', text: rest }, ...parts.slice(1)],
  };
}
