import { describe, expect, test } from 'bun:test';
import type { Look } from '../../src/program/shapes.ts';
import { walked, type Glance } from '../../src/program/walk.ts';

/**
 * Builds a glance at a page.
 * @param given What differs from a page with a picture and no link.
 * @returns The glance.
 */
function glance(given: Partial<Glance> = {}): Glance {
  return {
    status: 200,
    picture: new Uint8Array([1]),
    withheld: null,
    lost: [],
    errors: 0,
    text: 'hello',
    links: [],
    ...given,
  };
}

/**
 * Walks pages made of what the test gives.
 * @param pages The glance at each path; any other answers 404.
 * @param entries Where to start.
 * @param limits The limits.
 * @returns What was looked at, kept and reported.
 */
async function walk(
  pages: Readonly<Record<string, Partial<Glance>>>,
  entries: readonly string[],
  limits: { readonly pages: number; readonly bytes: number; readonly texts: number } = {
    pages: 40,
    bytes: 1000,
    texts: 1000,
  },
) {
  const asked: string[] = [];
  const kept: string[] = [];
  const reports: Look[] = [];
  const last = await walked(
    (path) => {
      asked.push(path);
      const given = pages[path];
      const missing = glance({ status: 404, picture: undefined, withheld: 'status' });
      return Promise.resolve(given === undefined ? missing : glance(given));
    },
    entries,
    {
      picture: (name) => {
        kept.push(name);
        return Promise.resolve();
      },
      report: (look) => {
        reports.push(look);
        return Promise.resolve();
      },
    },
    limits,
  );
  return { asked, kept, reports, last };
}

describe('walked', () => {
  test('looks at the entries, then at the pages each links to, every page once', async () => {
    const { asked, kept, last } = await walk(
      {
        '/': { links: ['/b', '/a.html'] },
        '/a.html': { links: ['/', '/c/'] },
        '/b': {},
        '/c/': {},
      },
      ['index.html'],
    );
    expect(asked).toEqual(['/', '/a.html', '/b', '/c/']);
    expect(kept).toEqual(['page-1.png', 'page-2.png', 'page-3.png', 'page-4.png']);
    expect(last.pages.map((page) => page.picture)).toEqual(kept);
    expect(last.full).toBe(false);
  });

  test('takes an index page by the address of its folder, and writes odd names as an address', async () => {
    const { asked } = await walk({}, ['index.html', 'docs/index.html', 'a b/é#1.html']);
    expect(asked).toEqual(['/', '/docs/', '/a%20b/%C3%A9%231.html']);
  });

  test('reports after every page, so a stopped walk leaves what it saw', async () => {
    const { reports } = await walk({ '/': { links: ['/a'] }, '/a': {} }, ['index.html']);
    expect(reports.map((look) => look.pages.length)).toEqual([1, 2]);
    expect(reports[0]?.texts).toEqual({ '/': 'hello' });
  });

  test('keeps no picture of a page it withholds, and still follows its links', async () => {
    const { asked, kept, last } = await walk(
      { '/': { picture: undefined, withheld: 'blank', links: ['/a'] } },
      ['index.html'],
    );
    expect(asked).toEqual(['/', '/a']);
    expect(kept).toEqual([]);
    expect(last.pages[0]).toEqual({
      path: '/',
      status: 200,
      picture: null,
      withheld: 'blank',
      lost: [],
      errors: 0,
    });
  });

  test('stops at the page limit and says pages were left out', async () => {
    const { asked, last } = await walk({ '/': { links: ['/a', '/b'] } }, ['index.html'], {
      pages: 2,
      bytes: 1000,
      texts: 1000,
    });
    expect(asked).toEqual(['/', '/a']);
    expect(last.full).toBe(true);
  });

  test('stops before the pictures are too many bytes together', async () => {
    const { kept, last } = await walk(
      {
        '/': { links: ['/a', '/b'], picture: new Uint8Array(6) },
        '/a': { picture: new Uint8Array(6) },
        '/b': {},
      },
      ['index.html'],
      { pages: 40, bytes: 10, texts: 1000 },
    );
    expect(kept).toEqual(['page-1.png']);
    expect(last.pages.map((page) => page.path)).toEqual(['/']);
    expect(last.full).toBe(true);
  });

  test('stops before the texts are too many bytes together', async () => {
    const { last } = await walk(
      { '/': { links: ['/a'], text: 'é'.repeat(5) }, '/a': { text: 'abcd' } },
      ['index.html'],
      { pages: 40, bytes: 1000, texts: 12 },
    );
    expect(Object.keys(last.texts)).toEqual(['/']);
    expect(last.full).toBe(true);
  });
});
