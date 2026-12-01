/** The characters HTML gives a meaning, and what each becomes. */
const entities: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Escapes every character HTML gives a meaning, so no text becomes markup.
 * @param text The text.
 * @returns The escaped text.
 */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => entities[character] ?? '');
}

/** A link to an https page, written after escaping, so its address holds no quote or angle bracket. */
const link = /\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)/g;

/**
 * Marks bold and italic in escaped text: `**bold**`, Slack's `*bold*` and `_italic_`.
 * @param text Escaped text with no code or link in it.
 * @returns The marked text.
 */
function emphasis(text: string): string {
  return text
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\s][^*\n]*?)\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1<em>$2</em>');
}

/**
 * Marks links and emphasis in escaped text with no code in it; a link's address is never marked.
 * @param text The escaped text.
 * @returns The marked text.
 */
function linked(text: string): string {
  let marked = '';
  let from = 0;
  for (const found of text.matchAll(link)) {
    const [whole, label = '', address = ''] = found;
    marked += emphasis(text.slice(from, found.index));
    marked += `<a href="${address}" rel="noopener noreferrer nofollow">${emphasis(label)}</a>`;
    from = found.index + whole.length;
  }
  return marked + emphasis(text.slice(from));
}

/**
 * Marks one line of escaped text: code spans first, left as they are, then links and emphasis.
 * @param text The escaped text.
 * @returns The marked text.
 */
function inline(text: string): string {
  return text
    .split(/`([^`\n]+)`/)
    .map((part, index) => (index % 2 === 1 ? `<code>${part}</code>` : linked(part)))
    .join('');
}

/** One bullet and the bullets indented under it. */
interface Bullet {
  readonly text: string;
  readonly children: string[];
}

/** A bullet line: its indent and its text. */
const bulletLine = /^( *)[-*] (.*)$/;

/**
 * Writes a list, with one level of nesting.
 * @param bullets The bullets.
 * @returns The list's HTML.
 */
function listHtml(bullets: readonly Bullet[]): string {
  const items = bullets.map((bullet) => {
    const nested =
      bullet.children.length === 0
        ? ''
        : `<ul>${bullet.children.map((child) => `<li>${inline(child)}</li>`).join('')}</ul>`;
    return `<li>${inline(bullet.text)}${nested}</li>`;
  });
  return `<ul>${items.join('')}</ul>`;
}

/** The blocks so far and the paragraph and list being read. */
interface Reading {
  readonly blocks: string[];
  paragraph: string[];
  bullets: Bullet[];
}

/**
 * Ends the paragraph and the list being read.
 * @param reading The reading.
 * @returns Nothing.
 */
function flush(reading: Reading): void {
  if (reading.paragraph.length > 0)
    reading.blocks.push(`<p>${inline(reading.paragraph.join(' '))}</p>`);
  if (reading.bullets.length > 0) reading.blocks.push(listHtml(reading.bullets));
  reading.paragraph = [];
  reading.bullets = [];
}

/**
 * Reads one escaped line into the blocks.
 * @param reading The reading.
 * @param line The line.
 * @returns Nothing.
 */
function readLine(reading: Reading, line: string): void {
  const heading = /^(#{1,3}) (.+)$/.exec(line);
  const bullet = bulletLine.exec(line);
  const last = reading.bullets.at(-1);
  if (heading !== null) {
    flush(reading);
    const level = heading[1]?.length ?? 1;
    reading.blocks.push(`<h${level}>${inline(heading[2] ?? '')}</h${level}>`);
  } else if (bullet !== null && (bullet[1] ?? '').length >= 2 && last !== undefined) {
    last.children.push(bullet[2] ?? '');
  } else if (bullet !== null) {
    if (reading.paragraph.length > 0) flush(reading);
    reading.bullets.push({ text: bullet[2] ?? '', children: [] });
  } else if (line.trim() === '') {
    flush(reading);
  } else {
    if (reading.bullets.length > 0) flush(reading);
    reading.paragraph.push(line.trim());
  }
}

/**
 * Renders a safe subset of markdown: every character is escaped first, then only headings of one to three `#`, `-` and `*` bullets with one level of nesting by a two-space indent, paragraphs, bold, italic, code and https links. No HTML in the text ever passes.
 * @param text The markdown.
 * @returns The HTML.
 */
export function renderMarkdown(text: string): string {
  const reading: Reading = { blocks: [], paragraph: [], bullets: [] };
  for (const line of escapeHtml(text).split(/\r?\n/)) readLine(reading, line);
  flush(reading);
  return reading.blocks.join('\n');
}
