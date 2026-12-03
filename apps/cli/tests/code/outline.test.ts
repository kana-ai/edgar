import { describe, expect, test } from 'bun:test';
import { languageOf } from '../../src/code/languages';
import { find, outline, type Entry } from '../../src/code/outline';

const source = [
  'class Queue {',
  '  push() {}',
  '  pop() {}',
  '}',
  'class Stack {',
  '  push() {}',
  '}',
  'function push() {}',
].join('\n');

/**
 * Outlines the shared TypeScript sample.
 * @returns Its symbols.
 */
async function entries(): Promise<readonly Entry[]> {
  const language = languageOf('sample.ts');
  if (language === undefined) throw new Error('TypeScript must be supported');
  const result = await outline(source, language);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

describe('outline', () => {
  test('gives each symbol its lines, kind, dotted name and depth', async () => {
    expect((await entries())[1]).toEqual({
      start: 2,
      end: 2,
      kind: 'method',
      name: 'push',
      qualified: 'Queue.push',
      depth: 1,
    });
  });

  test('keeps a file that does not parse cleanly, listing what it can read', async () => {
    const language = languageOf('broken.ts');
    if (language === undefined) throw new Error('TypeScript must be supported');
    const result = await outline('function ok() {}\nclass {{{', language);
    expect(result.ok && result.value.map((entry) => entry.qualified)).toContain('ok');
  });

  test('outlines a deeply nested expression without overflowing the stack', async () => {
    const language = languageOf('deep.js');
    if (language === undefined) throw new Error('JavaScript must be supported');
    const deep = `const sum = ${Array.from({ length: 50_000 }, () => 'a').join(' + ')};\nfunction after() {}`;
    const result = await outline(deep, language);
    expect(result.ok && result.value.map((entry) => entry.qualified)).toEqual(['after']);
  });

  test('keeps an object only when it, or an object inside it, holds a function', async () => {
    const language = languageOf('nested.js');
    if (language === undefined) throw new Error('JavaScript must be supported');
    const nested = 'const a = { b: { n: 1 }, c: { f() {} } };\nconst d = { e: { n: 1 } };';
    const result = await outline(nested, language);
    expect(result.ok && result.value.map((entry) => entry.qualified)).toEqual([
      'a',
      'a.c',
      'a.c.f',
    ]);
  });
});

describe('find', () => {
  test('a dotted name matches only that member', async () => {
    expect(find(await entries(), 'Stack.push').map((entry) => entry.start)).toEqual([6]);
  });

  test('a plain name matches every symbol with that name', async () => {
    expect(find(await entries(), 'push').map((entry) => entry.qualified)).toEqual([
      'Queue.push',
      'Stack.push',
      'push',
    ]);
  });

  test('a name that is only the end of another name matches nothing', async () => {
    expect(find(await entries(), 'sh')).toEqual([]);
  });
});
