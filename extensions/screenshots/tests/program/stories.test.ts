import { describe, expect, test } from 'bun:test';
import { storiesOf, toldIn } from '../../src/program/stories.ts';

/**
 * Finds the stories a change reaches.
 * @param files The story files, by how many imports they are away, undefined for one that is not reached.
 * @param tellers The folders whose package tells stories.
 * @param also What else the change reaches.
 * @returns What was found.
 */
function find(
  files: Readonly<Record<string, number | undefined>>,
  tellers: readonly string[],
  also: Readonly<Record<string, number>> = {},
) {
  const away = new Map(
    Object.entries({ ...files, ...also }).flatMap(([path, at]) =>
      at === undefined ? [] : [[path, at] as const],
    ),
  );
  return storiesOf(Object.keys(files), away, Object.keys(also), tellers);
}

describe('storiesOf', () => {
  test('names the stories of the package over them, nearest first', () => {
    const files = {
      'app/b.stories.tsx': 1,
      'app/a.stories.tsx': 2,
      'app/c.stories.tsx': undefined,
    };
    expect(find(files, ['app'])).toEqual({
      folder: 'app',
      stories: ['app/b.stories.tsx', 'app/a.stories.tsx'],
    });
  });

  test('puts the story named as a changed file before others as near', () => {
    const files = { 'app/Accordion/index.stories.tsx': 1, 'app/Spinner/index.stories.tsx': 1 };
    const spinner = find(files, ['app'], { 'kit/v2/Spinner/index.tsx': 0 });
    expect(spinner?.stories[0]).toBe('app/Spinner/index.stories.tsx');
    const flat = { 'app/Accordion.stories.tsx': 1, 'app/Spinner.stories.tsx': 1 };
    const beside = find(flat, ['app'], { 'app/Spinner.vue': 0 });
    expect(beside?.stories[0]).toBe('app/Spinner.stories.tsx');
  });

  test('names ten at most', () => {
    const files = Object.fromEntries(
      Array.from({ length: 12 }, (_, at) => [`a${at}.stories.ts`, 1]),
    );
    expect(find(files, ['.'])?.stories).toHaveLength(10);
  });

  test('takes the package with the nearest story, then the one with more', () => {
    const files = { 'a/x.stories.js': 2, 'a/y.stories.js': 2, 'b/x.stories.js': 1 };
    expect(find(files, ['a', 'b'])?.folder).toBe('b');
    const more = { 'a/x.stories.js': 2, 'b/x.stories.js': 2, 'b/y.stories.js': 2 };
    expect(find(more, ['a', 'b'])?.folder).toBe('b');
  });

  test('gives a story with no such package over it to the only one there is', () => {
    const files = { 'packages/kit/x.stories.tsx': 1 };
    expect(find(files, ['apps/book'])?.folder).toBe('apps/book');
    expect(find(files, ['apps/book', 'apps/other'])).toBeUndefined();
    expect(find(files, [])).toBeUndefined();
  });

  test('reaches every story of a package whose stories are drawn with a changed file', () => {
    const files = {
      'app/a.stories.tsx': undefined,
      'app/b.stories.tsx': 1,
      'app/c.stories.tsx': 3,
    };
    expect(find(files, ['app'], { 'app/.storybook/preview.ts': 1 })?.stories).toEqual([
      'app/b.stories.tsx',
      'app/a.stories.tsx',
      'app/c.stories.tsx',
    ]);
    expect(
      find({ 'b/a.stories.tsx': undefined }, ['b'], { 'app/.storybook/preview.ts': 1 }),
    ).toBeUndefined();
  });

  test('knows a story the change takes away, and none when none is reached', () => {
    const gone = storiesOf([], new Map([['app/a.stories.tsx', 0]]), ['app/a.stories.tsx'], ['app']);
    expect(gone?.stories).toEqual(['app/a.stories.tsx']);
    expect(find({ 'app/a.stories.tsx': undefined }, ['app'])).toBeUndefined();
    expect(find({ 'app/a.stories.md': 1, 'app/a.tsx': 1 }, ['app'])).toBeUndefined();
  });
});

describe('toldIn', () => {
  const entry = (id: string, importPath: string, type = 'story') => ({ id, importPath, type });
  const index = (...entries: readonly object[]) => ({
    v: 5,
    entries: Object.fromEntries(entries.map((entry, at) => [at, entry])),
  });

  test('names the stories of the files, in the order of the files', () => {
    const given = index(
      entry('a--one', './src/a.stories.tsx'),
      entry('b--one', './src/b.stories.tsx'),
      entry('b--two', './src/b.stories.tsx'),
      entry('b--docs', './src/b.stories.tsx', 'docs'),
      entry('kit--one', '../kit/k.stories.tsx'),
      entry('c--one', './src/c.stories.tsx'),
    );
    const files = ['app/src/b.stories.tsx', 'kit/k.stories.tsx', 'app/src/a.stories.tsx'];
    expect(toldIn(given, 'app', files)).toEqual(['b--one', 'b--two', 'kit--one', 'a--one']);
    expect(toldIn(index(entry('a--one', './a.stories.tsx')), '.', ['a.stories.tsx'])).toEqual([
      'a--one',
    ]);
  });

  test('names as many as are looked at', () => {
    const many = index(
      ...Array.from({ length: 50 }, (_, at) => entry(`a--${at}`, './a.stories.ts')),
    );
    expect(toldIn(many, '.', ['a.stories.ts'])).toHaveLength(40);
  });

  test('names none in what is no index', () => {
    for (const value of [undefined, 'x', { entries: 'x' }, { entries: { a: 1, b: { id: 1 } } }])
      expect(toldIn(value, '.', ['a.stories.ts'])).toEqual([]);
  });
});
