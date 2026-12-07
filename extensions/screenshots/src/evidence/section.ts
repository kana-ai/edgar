import type { RunEvidence } from '@edgar/core';
import type { Compared, Outcome, Reason } from './compare';

/** The most pages shown with pictures, two files each, and the most notes and characters of the section. */
const limits = { pages: 10, notes: 20, characters: 8000 };

/** What a page is called. */
type Noun = 'page' | 'story';

/** What several of them are called. */
const plurals = { page: 'pages', story: 'stories' } as const satisfies Record<Noun, string>;

/** What the heading of a shown page says. */
const headings = new Map<Outcome, string>([
  ['changed', 'changed'],
  ['unconfirmed', 'changed, but the base commit was looked at only once, so it may be chance'],
  ['new', 'is new'],
  ['drawn', 'had no picture before'],
  ['removed', 'is gone'],
]);

/** Why a page has no picture by its nature, so a reader gets one count of them, not a line for each. */
const natural = new Set<Reason | null>(['template', 'blank']);

/**
 * Whether a page has no picture by its nature, before and after alike, such as a template a server fills or a page that shows nothing.
 * @param page The page.
 * @returns Whether it does.
 */
function unpicturable(page: Compared): boolean {
  return page.outcome === 'unseen' && natural.has(page.withheld);
}

/**
 * Writes a text a page gave as code no mark of it can leave.
 * @param text The text.
 * @returns The code.
 */
function code(text: string): string {
  return `\`${plain(text)}\``;
}

/**
 * Keeps the characters of an address and cuts a long one.
 * @param text The text.
 * @returns The text.
 */
function plain(text: string): string {
  const kept = text.replaceAll(/[^A-Za-z0-9/._~%-]/g, '?');
  return kept.length > 80 ? `${kept.slice(0, 79)}…` : kept;
}

/**
 * Says why a page has no picture.
 * @param reason Why.
 * @param status The status it answered.
 * @returns The words.
 */
function why(reason: Reason | null, status: number): string {
  switch (reason) {
    case 'status':
      return `it answered ${status}`;
    case 'login':
      return 'it asks for a sign-in';
    case 'blank':
      return 'it shows nothing';
    case 'template':
      return 'it is a template that a server fills';
    case 'late':
      return 'it was not ready in time';
    case 'failed':
    case null:
      return 'the browser could not draw it';
    case 'large':
      return 'it is too large';
    case 'credential':
      return 'its text holds what looks like a credential';
    default:
      reason satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Says what a reader must know of a page beside its pictures.
 * @param page The page.
 * @returns The notes.
 */
function notesOf(page: Compared): string[] {
  const name = code(page.path);
  const reason = why(page.withheld, page.status);
  if (page.outcome === 'broken')
    return [`- ${name} had a picture before and has none now: ${reason}.`];
  if (page.outcome === 'unseen') return [`- ${name} has no picture: ${reason}.`];
  if (page.outcome === 'unstable')
    return [`- ${name} was not compared: two looks at the base commit differ.`];
  if (page.outcome === 'same' || page.outcome === 'removed') return [];
  const lost = page.lost.map((file) => code(file)).join(', ');
  const thrown = page.errors === 1 ? '1 error' : `${page.errors} errors`;
  return [
    ...(lost === '' ? [] : [`- ${name} could not load ${lost}.`]),
    ...(page.errors === 0 ? [] : [`- ${name}: its scripts threw ${thrown}.`]),
  ];
}

/**
 * Shows one page: its heading, and its pictures side by side when it has two.
 * @param page The page.
 * @param index Its place among the shown pages.
 * @returns Its lines and its files.
 */
function pictured(
  page: Compared,
  index: number,
): { readonly lines: readonly string[]; readonly files: RunEvidence['files'] } {
  const side = (label: string, contents: Uint8Array | undefined): RunEvidence['files'] =>
    contents === undefined ? [] : [{ name: `${label}-${index + 1}.png`, contents }];
  const before = side('before', page.before);
  const after = side('after', page.after);
  const image = (label: string, files: RunEvidence['files']): string =>
    files.map((file) => `![${label}: ${plain(page.path)}](evidence:${file.name})`).join('');
  const heading = `${code(page.path)} ${headings.get(page.outcome) ?? ''}`.trim();
  const both = before.length > 0 && after.length > 0;
  const lines = both
    ? [
        '| Before | After |',
        '| --- | --- |',
        `| ${image('Before', before)} | ${image('After', after)} |`,
      ]
    : [image('Before', before) + image('After', after)];
  return { lines: ['', heading, '', ...lines], files: [...before, ...after] };
}

/**
 * Says how many pages look different.
 * @param different How many.
 * @param total How many were looked at.
 * @param noun What one is called.
 * @returns The sentence.
 */
function countOf(different: number, total: number, noun: Noun): string {
  if (total === 0) return `No ${noun} this change reaches can have a picture.`;
  if (different > 0)
    return `${different} of ${total} ${total === 1 ? noun : plurals[noun]} ${different === 1 ? 'looks' : 'look'} different.`;
  return total === 1
    ? `The ${noun} looked at looks the same as before.`
    : `None of the ${total} ${plurals[noun]} looked at looks different.`;
}

/**
 * Shows what a change did to the pages it reaches: the pages that look different, before and after, at most ten, a note for each page a reader cannot see or should read with care, and one count of the pages that never have a picture, such as templates a server fills, which are not counted among those looked at.
 * @param pages The pages, compared.
 * @param full Whether pages were left out.
 * @param noun What a page is called.
 * @returns The section and its pictures; nothing when no page was found.
 */
export function shown(pages: readonly Compared[], full: boolean, noun: Noun = 'page'): RunEvidence {
  if (pages.length === 0) return { section: '', files: [] };
  const all =
    noun === 'page' ? pages : pages.map((page) => ({ ...page, path: page.path.slice(1) }));
  const named = all.filter((page) => !unpicturable(page));
  const skipped = all.length - named.length;
  const different = named.filter((page) => headings.has(page.outcome));
  const broken = named.filter((page) => page.outcome === 'broken');
  const pictures = different.slice(0, limits.pages).map(pictured);
  const more = different.length - pictures.length;
  const notes = named.flatMap(notesOf);
  const rest = notes.length - limits.notes;
  const ends = [
    ...notes.slice(0, limits.notes),
    ...(rest > 0 ? [`- ${rest} more notes are left out.`] : []),
    ...(more > 0 ? [`- ${more} more ${plurals[noun]} look different and are not shown.`] : []),
    ...(full ? [`- More ${plurals[noun]} than these exist; the rest were not looked at.`] : []),
    ...(skipped === 0
      ? []
      : [
          `- ${skipped} ${skipped === 1 ? noun : plurals[noun]} not counted: templates a server fills, or empty, so they never have a picture.`,
        ]),
  ];
  const total = named.length;
  const section = [
    '### Screenshots',
    '',
    countOf(different.length + broken.length, total, noun),
    ...pictures.flatMap((picture) => picture.lines),
    ...(ends.length === 0 ? [] : ['', ...ends]),
  ].join('\n');
  return {
    section: section.length > limits.characters ? cut(section) : section,
    files: pictures.flatMap((picture) => picture.files),
  };
}

/**
 * Cuts a section at its last whole line within the limit.
 * @param section The section.
 * @returns The section.
 */
function cut(section: string): string {
  return section.slice(0, section.lastIndexOf('\n', limits.characters));
}
