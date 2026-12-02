import { describe, expect, test } from 'bun:test';
import { compared, type Looked } from '../../src/evidence/compare';
import type { Seen } from '../../src/program/shapes';

/**
 * Builds a look from the pages the test gives.
 * @param pages Each page's picture bytes, or why it has none.
 * @param full Whether pages were left out.
 * @returns The look.
 */
function look(pages: Readonly<Record<string, number | Seen['withheld']>>, full = false): Looked {
  const seen = Object.entries(pages).map(([path, given]): Seen => {
    const shown = typeof given === 'number';
    return {
      path,
      status: given === 'status' ? 404 : 200,
      picture: shown ? 'page.png' : null,
      withheld: shown ? null : given,
      lost: [],
      errors: 0,
    };
  });
  const pictures = new Map(
    Object.entries(pages).flatMap(([path, given]) =>
      typeof given === 'number' ? [[path, new Uint8Array([given])] as const] : [],
    ),
  );
  return { pages: seen, pictures, full, served: true };
}

/**
 * Names each page's outcome.
 * @param base The first look at the base.
 * @param change The look at the change.
 * @param again The second look at the base, if there was one.
 * @returns The outcomes by path.
 */
function outcomes(base: Looked, change: Looked, again?: Looked): Readonly<Record<string, string>> {
  const pages = compared(base, change, again, []);
  return Object.fromEntries(pages.map((page) => [page.path, page.outcome]));
}

describe('compared', () => {
  test('calls a page changed when both looks at the base agree and the change differs', () => {
    const base = look({ '/': 1, '/a': 1 });
    expect(outcomes(base, look({ '/': 1, '/a': 2 }), base)).toEqual({
      '/': 'same',
      '/a': 'changed',
    });
  });

  test('calls a page unstable when the two looks at the base differ', () => {
    expect(outcomes(look({ '/': 1 }), look({ '/': 2 }), look({ '/': 3 }))).toEqual({
      '/': 'unstable',
    });
    expect(outcomes(look({ '/': 1 }), look({ '/': 2 }), look({ '/': 'late' }))).toEqual({
      '/': 'unstable',
    });
  });

  test('calls a page that differs unconfirmed when the base was looked at once', () => {
    expect(outcomes(look({ '/': 1 }), look({ '/': 2 }))).toEqual({ '/': 'unconfirmed' });
    expect(outcomes(look({ '/': 1 }), look({ '/': 2 }), look({}, true))).toEqual({
      '/': 'unconfirmed',
    });
  });

  test('tells a new page and a removed one', () => {
    expect(outcomes(look({ '/b': 'status' }), look({ '/a': 1, '/b': 1 }))).toEqual({
      '/a': 'new',
      '/b': 'new',
    });
    expect(outcomes(look({ '/a': 1, '/b': 1 }), look({ '/b': 'status' }))).toEqual({
      '/a': 'removed',
      '/b': 'removed',
    });
  });

  test('never calls a page new or removed when the other look left pages out', () => {
    expect(outcomes(look({}, true), look({ '/a': 1 }))).toEqual({});
    expect(outcomes(look({ '/a': 1 }), look({}, true))).toEqual({});
  });

  test('calls a page broken when the change takes its picture away', () => {
    expect(outcomes(look({ '/': 1 }), look({ '/': 'blank' }))).toEqual({ '/': 'broken' });
    expect(outcomes(look({ '/': 1 }), look({ '/': 'late' }))).toEqual({ '/': 'broken' });
  });

  test('never calls a page new that was there before without a picture', () => {
    expect(outcomes(look({ '/': 'blank' }), look({ '/': 1 }))).toEqual({ '/': 'drawn' });
    expect(outcomes(look({ '/': 'late' }), look({ '/': 1 }))).toEqual({ '/': 'drawn' });
  });

  test('calls a page with no picture in either unseen, and says nothing of one that is in neither', () => {
    expect(outcomes(look({ '/': 'late' }), look({ '/': 'late' }))).toEqual({ '/': 'unseen' });
    expect(outcomes(look({ '/x': 'status' }), look({ '/x': 'status' }))).toEqual({});
    expect(outcomes(look({}), look({ '/x': 'status' }))).toEqual({});
    expect(outcomes(look({}), look({ '/x': 'template' }))).toEqual({ '/x': 'unseen' });
  });

  test('puts the pages whose own file changed first, then the others by path', () => {
    const base = look({ '/a': 1, '/b': 1, '/c/': 1 });
    const change = look({ '/a': 2, '/b': 2, '/c/': 2 });
    const pages = compared(base, change, base, ['/c/']);
    expect(pages.map((page) => page.path)).toEqual(['/c/', '/a', '/b']);
  });

  test('gives each page its pictures', () => {
    const base = look({ '/': 1 });
    const [page] = compared(base, look({ '/': 2 }), base, []);
    expect([page?.before, page?.after]).toEqual([new Uint8Array([1]), new Uint8Array([2])]);
  });
});
