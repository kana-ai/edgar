import { problem, type Problem, type Problems } from '@edgar/core';
import { dirname, join, normalize } from 'node:path';
import { errors } from '../error';

/** One text file of the repository, by its path from the root. */
export interface Page {
  readonly path: string;
  readonly text: string;
}

/**
 * Blanks every fenced code block, keeping its lines, so code is never read as a heading or a link.
 * @param text The Markdown.
 * @returns The same lines, with those inside a fence empty.
 */
function unfenced(text: string): readonly string[] {
  let fenced = false;
  return text.split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return '';
    }
    return fenced ? '' : line;
  });
}

/**
 * Lists the anchors GitHub gives the headings of a Markdown page.
 * @param text The Markdown.
 * @returns Each heading's anchor, with -1, -2 after a repeated one.
 */
export function anchorsOf(text: string): ReadonlySet<string> {
  const seen = new Map<string, number>();
  const anchors = new Set<string>();
  for (const line of unfenced(text)) {
    const title = /^#{1,6}\s+(.+?)(?:\s+#+)?\s*$/.exec(line)?.[1];
    if (title === undefined) continue;
    const base = title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '')
      .replaceAll(' ', '-');
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

/**
 * Finds every relative link or anchor in the pages that leads nowhere. Links to other sites are not followed, and a change entry's links start at the root, where CHANGELOG.md takes them.
 * @param pages The Markdown pages, by path from the repository root.
 * @param exists Tells whether a path from the root is a file or folder.
 * @returns One problem per broken link.
 */
export function brokenLinks(pages: readonly Page[], exists: (path: string) => boolean): Problems {
  const anchors = new Map(pages.map((page) => [page.path, anchorsOf(page.text)]));
  const broken: Problem[] = [];
  for (const page of pages) {
    const entry = page.path.startsWith('changes/') && page.path !== 'changes/README.md';
    const base = entry ? '' : dirname(page.path);
    unfenced(page.text).forEach((line, index) => {
      const prose = line.replace(/`[^`]*`/g, (code) => ' '.repeat(code.length));
      for (const match of prose.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = match[1] ?? '';
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
        const hash = target.indexOf('#');
        const path = hash === -1 ? target : target.slice(0, hash);
        const anchor = hash === -1 ? '' : target.slice(hash + 1);
        const resolved = path === '' ? page.path : normalize(join(base, path)).replace(/\/$/, '');
        const where = { file: page.path, line: index + 1, target };
        if (!exists(resolved)) {
          broken.push(problem(errors, 'error_docs_link_missing', where));
          continue;
        }
        const headings = anchors.get(resolved);
        if (anchor !== '' && headings !== undefined && !headings.has(anchor))
          broken.push(
            problem(errors, 'error_docs_anchor_missing', { ...where, page: resolved, anchor }),
          );
      }
    });
  }
  return broken;
}
