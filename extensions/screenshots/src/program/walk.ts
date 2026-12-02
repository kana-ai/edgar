import type { Look, Seen, Withheld } from './shapes';

/** One look at a page: what it answered, its picture or why there is none, what it lost, its text, and the pages of the same site it links to. */
export interface Glance {
  readonly status: number;
  readonly picture: Uint8Array | undefined;
  readonly withheld: Withheld | null;
  readonly lost: readonly string[];
  readonly errors: number;
  readonly text: string;
  readonly links: readonly string[];
}

/** Where a walk leaves what it sees. */
export interface Keep {
  readonly picture: (name: string, bytes: Uint8Array) => Promise<void>;
  readonly report: (look: Look) => Promise<void>;
}

/** The most pages, bytes of pictures and bytes of text one walk leaves. */
export interface Limits {
  readonly pages: number;
  readonly bytes: number;
  readonly texts: number;
}

/**
 * Writes a file's path as the address a browser asks for; an index page is asked for by its folder.
 * @param file The file, as its folder sees it.
 * @returns The address's path.
 */
export function addressOf(file: string): string {
  const named = file === 'index.html' ? '' : file.replace(/\/index\.html$/, '/');
  return `/${named.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * Looks at pages, from the entries over the links of each page in order of address, every page once, and reports after each one.
 * @param look Looks at one page.
 * @param entries The pages to start from, as files.
 * @param keep Where pictures and reports go.
 * @param limits The limits.
 * @returns What was seen.
 */
export async function walked(
  look: (path: string) => Promise<Glance>,
  entries: readonly string[],
  keep: Keep,
  limits: Limits,
): Promise<Look> {
  const queue = [...new Set(entries.map(addressOf))];
  const known = new Set(queue);
  const pages: Seen[] = [];
  const texts: Record<string, string> = {};
  let bytes = 0;
  let written = 0;
  let full = false;
  while (queue.length > 0 && !full) {
    const path = queue.shift() ?? '/';
    const glance = await look(path);
    const size = glance.picture?.byteLength ?? 0;
    const length = Buffer.byteLength(glance.text);
    if (bytes + size > limits.bytes || written + length > limits.texts) {
      full = true;
      break;
    }
    bytes += size;
    written += length;
    const { status, withheld, lost, errors } = glance;
    const picture = glance.picture === undefined ? null : `page-${pages.length + 1}.png`;
    if (picture !== null && glance.picture !== undefined)
      await keep.picture(picture, glance.picture);
    pages.push({ path, status, picture, withheld, lost, errors });
    texts[path] = glance.text;
    for (const link of glance.links.toSorted())
      if (!known.has(link)) {
        known.add(link);
        queue.push(link);
      }
    full = pages.length >= limits.pages && queue.length > 0;
    await keep.report({ pages: [...pages], texts: { ...texts }, full, served: true });
  }
  return { pages, texts, full, served: true };
}
