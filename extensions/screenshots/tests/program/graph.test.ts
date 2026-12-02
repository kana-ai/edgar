import { describe, expect, test } from 'bun:test';
import { graphOf, importsOf, reached, type Packages } from '../../src/program/graph.ts';

const none: Packages = { folders: new Map(), outside: new Set() };

/**
 * Reads what a change reaches.
 * @param sources The files with their text.
 * @param changed The changed files.
 * @param packages The packages of the copy.
 * @returns The distance of each file it reaches.
 */
function reach(
  sources: Readonly<Record<string, string>>,
  changed: readonly string[],
  packages: Packages = none,
): Readonly<Record<string, number>> {
  const graph = graphOf(new Map(Object.entries(sources)), packages);
  return Object.fromEntries(reached(graph, changed));
}

describe('importsOf', () => {
  test('finds what scripts and styles import', () => {
    const text = [
      `import a from './a';`,
      `import "./b.css";`,
      `export { c } from '../c';`,
      `const d = await import('./d');`,
      `const e = require("./e");`,
      `@import './f.css';`,
      `@import url("./g.css");`,
      `@use 'h';`,
      `import {\n  i,\n} from './i';`,
      `const from = 'text';`,
    ].join('\n');
    expect(importsOf(text)).toEqual([
      './a',
      './b.css',
      '../c',
      './d',
      './e',
      './f.css',
      './g.css',
      'h',
      './i',
    ]);
  });
});

describe('reached', () => {
  test('goes from a file to those that import it, nearest first', () => {
    const sources = {
      'src/a.ts': '',
      'src/b.tsx': `import './a'`,
      'src/ui/index.tsx': `import '../b.tsx'`,
      'src/c.stories.tsx': `import { x } from './ui'`,
      'src/other.tsx': '',
    };
    expect(reach(sources, ['src/a.ts'])).toEqual({
      'src/a.ts': 0,
      'src/b.tsx': 1,
      'src/ui/index.tsx': 2,
      'src/c.stories.tsx': 3,
    });
  });

  test('follows an import written from a root the project named, to the file nearest to it', () => {
    const sources = {
      'web/src/ui/Button/index.tsx': '',
      'lib/src/ui/Button/index.tsx': '',
      'web/src/page.tsx': `import '@/ui/Button'`,
    };
    expect(reach(sources, ['web/src/ui/Button/index.tsx'])).toMatchObject({
      'web/src/page.tsx': 1,
    });
    expect(reach(sources, ['lib/src/ui/Button/index.tsx'])).toEqual({
      'lib/src/ui/Button/index.tsx': 0,
    });
  });

  test('finds the file of a package of the copy that an import names', () => {
    const sources = {
      'packages/kit/src/v2/Button/index.tsx': '',
      'packages/kit/src/v2/Spinner.tsx': '',
      'packages/kit/src/index.ts': `export * from './v2/Button'`,
      'other/v2/Spinner.tsx': '',
      'app/a.tsx': `import '@m/kit/v2/Button'`,
      'app/b.tsx': `import '@m/kit/v2/Spinner'`,
      'app/c.tsx': `import '@m/kit'`,
    };
    const packages: Packages = {
      folders: new Map([['@m/kit', 'packages/kit']]),
      outside: new Set(['@m/kit']),
    };
    expect(reach(sources, ['packages/kit/src/v2/Spinner.tsx'], packages)).toEqual({
      'packages/kit/src/v2/Spinner.tsx': 0,
      'app/b.tsx': 1,
    });
    expect(reach(sources, ['other/v2/Spinner.tsx'], packages)).toEqual({
      'other/v2/Spinner.tsx': 0,
    });
    expect(reach(sources, ['packages/kit/src/v2/Button/index.tsx'], packages)).toEqual({
      'packages/kit/src/v2/Button/index.tsx': 0,
      'packages/kit/src/index.ts': 1,
      'app/a.tsx': 1,
      'app/c.tsx': 2,
    });
  });

  test('takes a package of the copy as all its files when no file is named, and one from outside as none', () => {
    const sources = {
      'packages/kit/lib/deep.tsx': '',
      'map.ts': '',
      'app/a.tsx': `import '@m/kit'`,
      'app/b.tsx': `import '@m/kit/button'`,
      'app/c.tsx': `import 'lodash/map'`,
    };
    const packages: Packages = {
      folders: new Map([['@m/kit', 'packages/kit']]),
      outside: new Set(['lodash']),
    };
    expect(reach(sources, ['packages/kit/lib/deep.tsx'], packages)).toMatchObject({
      'app/a.tsx': 2,
      'app/b.tsx': 2,
    });
    expect(reach(sources, ['map.ts'], packages)).toEqual({ 'map.ts': 0 });
    const inner = {
      ...packages,
      folders: new Map([...packages.folders, ['@m/in', 'packages/kit/lib']]),
    };
    expect(reach(sources, ['packages/kit/lib/deep.tsx'], inner)).toEqual({
      'packages/kit/lib/deep.tsx': 0,
    });
  });

  test('ends in a circle of imports, and knows a file that is gone', () => {
    const sources = { 'a.ts': `import './b'`, 'b.ts': `import './a'; import './gone'` };
    expect(reach(sources, ['a.ts'])).toEqual({ 'a.ts': 0, 'b.ts': 1 });
    expect(reach(sources, ['gone.ts'])).toEqual({ 'gone.ts': 0, 'b.ts': 1, 'a.ts': 2 });
  });
});
