/** A link a mail lists: what it says and where it points. */
export interface MailLink {
  readonly label: string;
  readonly url: string;
}

/** One mail as SendGrid takes it: a subject, a plain text body and the same body as html. */
export interface Mail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** The longest subject kept before it is cut. */
const longestSubject = 150;

/** The longest paragraph kept before it is cut, so a runaway question never outgrows a mail. */
const longestParagraph = 5000;

/**
 * Escapes the five characters html reads as markup, so text a model or a person wrote is never read as html.
 * @param text The text.
 * @returns The text with `&`, `<`, `>`, `"` and `'` escaped.
 */
function escapedHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Cuts a text longer than a limit and marks the cut with an ellipsis.
 * @param text The text.
 * @param longest The most characters kept before the ellipsis.
 * @returns The text, or its start followed by `…`.
 */
function cut(text: string, longest: number): string {
  return text.length <= longest ? text : `${text.slice(0, longest)}…`;
}

/**
 * Keeps only web links, so no other scheme ever reaches a mail.
 * @param url The link, if any.
 * @returns The link when it is http or https, otherwise undefined.
 */
export function webLink(url: string | undefined): string | undefined {
  return url !== undefined && /^https?:\/\//i.test(url) ? url : undefined;
}

/**
 * Writes a mail from its subject, its paragraphs and its links, the same in plain text and in html, ending with EDGAR.
 * @param subject The subject, folded onto one line and cut.
 * @param paragraphs The paragraphs, empty ones dropped.
 * @param links The links, listed after the paragraphs.
 * @returns The mail.
 */
export function rendered(
  subject: string,
  paragraphs: readonly string[],
  links: readonly MailLink[],
): Mail {
  const kept = paragraphs
    .map((paragraph) => cut(paragraph.trim(), longestParagraph))
    .filter((paragraph) => paragraph !== '');
  const text = [...kept, links.map((link) => `${link.label}: ${link.url}`).join('\n'), 'EDGAR']
    .filter((part) => part !== '')
    .join('\n\n');
  const items = links.map(
    (link) => `<li><a href="${escapedHtml(link.url)}">${escapedHtml(link.label)}</a></li>`,
  );
  const html = [
    ...kept.map((paragraph) => `<p>${escapedHtml(paragraph).replaceAll('\n', '<br>')}</p>`),
    items.length === 0 ? '' : `<ul>${items.join('')}</ul>`,
    '<p>EDGAR</p>',
  ].join('');
  return { subject: cut(subject.replace(/\s+/g, ' ').trim(), longestSubject), text, html };
}
