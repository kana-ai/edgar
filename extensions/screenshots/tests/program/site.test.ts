import { describe, expect, test } from 'bun:test';
import { drawn, siteOf } from '../../src/program/site.ts';

describe('siteOf', () => {
  test('serves the topmost folder with an index page over a changed file', () => {
    expect(siteOf(['index.html', 'docs/index.html', 'docs/a.css'], ['docs/a.css'], [])).toEqual({
      kind: 'site',
      root: '.',
      entries: ['index.html'],
    });
    expect(siteOf(['web/index.html', 'web/css/a.css'], ['web/css/a.css'], [])).toEqual({
      kind: 'site',
      root: 'web',
      entries: ['index.html'],
    });
  });

  test('starts from the changed pages too, a deleted one included', () => {
    const found = siteOf(['web/index.html', 'web/b.html'], ['web/b.html', 'web/gone.html'], []);
    expect(found).toEqual({
      kind: 'site',
      root: 'web',
      entries: ['index.html', 'b.html', 'gone.html'],
    });
  });

  test('starts from every page, nearest first, when no folder has an index page', () => {
    const files = ['pages/deep/c.html', 'pages/b.html', 'pages/a.html', 'styles/x.css'];
    expect(siteOf(files, ['styles/x.css'], [])).toEqual({
      kind: 'site',
      root: '.',
      entries: ['pages/a.html', 'pages/b.html', 'pages/deep/c.html'],
    });
  });

  test('serves the folder most of the change is in', () => {
    const files = ['a/index.html', 'b/index.html'];
    const changed = ['a/x.css', 'b/y.css', 'b/z.css'];
    expect(siteOf(files, changed, [])).toMatchObject({ kind: 'site', root: 'b' });
  });

  test('says a folder that builds its pages must be built, when a change there draws a page', () => {
    const files = ['app/index.html', 'app/src/main.tsx', 'app/package.json'];
    expect(siteOf(files, ['app/src/main.tsx'], ['app'])).toEqual({ kind: 'build', folder: 'app' });
    expect(siteOf(files, ['app/public/about.html'], ['app'])).toEqual({
      kind: 'build',
      folder: 'app',
    });
  });

  test('names the nearest folder that builds, inside one that builds too', () => {
    const files = ['package.json', 'apps/web/package.json', 'apps/web/src/a.tsx'];
    expect(siteOf(files, ['apps/web/src/a.tsx'], ['.', 'apps/web'])).toEqual({
      kind: 'build',
      folder: 'apps/web',
    });
  });

  test('counts a script of a built folder only beside the files of a page, and a picture where there are any', () => {
    const files = ['app/package.json', 'app/src/a.tsx', 'app/src/a.ts', 'app/server/b.ts'];
    const built = { kind: 'build', folder: 'app' } as const;
    expect(siteOf(files, ['app/src/a.ts'], ['app'])).toEqual(built);
    expect(siteOf(files, ['app/src/gone.js'], ['app'])).toEqual(built);
    expect(siteOf(files, ['app/server/b.ts'], ['app'])).toEqual({ kind: 'none' });
    expect(siteOf(files, ['app/c.ts'], ['app'])).toEqual({ kind: 'none' });
    expect(siteOf(files, ['app/public/logo.svg'], ['app'])).toEqual(built);
    expect(siteOf(['app/package.json'], ['app/logo.svg'], ['app'])).toEqual({ kind: 'none' });
    expect(siteOf(['index.html', 'a.ts'], ['a.ts'], [])).toEqual({ kind: 'none' });
  });

  test('takes a plain page beside a built folder as it is', () => {
    const files = ['site/index.html', 'app/package.json'];
    expect(siteOf(files, ['site/index.html'], ['app'])).toMatchObject({ kind: 'site' });
  });

  test('finds nothing when the change draws no page', () => {
    expect(siteOf(['index.html', 'src/a.go'], ['src/a.go', 'README.md'], [])).toEqual({
      kind: 'none',
    });
    expect(siteOf(['src/a.css'], ['src/a.css'], [])).toEqual({ kind: 'none' });
  });

  test('takes a script or an image as drawing only below a folder with pages', () => {
    expect(siteOf(['web/index.html', 'web/a.js'], ['web/a.js'], [])).toMatchObject({ root: 'web' });
    expect(siteOf(['web/index.html', 'tools/a.js'], ['tools/a.js'], [])).toEqual({ kind: 'none' });
    expect(siteOf(['app/package.json'], ['app/server.js'], ['app'])).toEqual({ kind: 'none' });
  });

  test('starts from at most forty pages', () => {
    const files = Array.from({ length: 60 }, (_, index) => `p${index}.html`);
    const found = siteOf(files, ['p1.html'], []);
    expect(found.kind === 'site' ? found.entries.length : 0).toBe(40);
    expect(found.kind === 'site' ? found.entries[0] : '').toBe('p1.html');
  });
});

describe('drawn', () => {
  test('tells the files that draw a page from the others', () => {
    for (const path of ['a.html', 'A.HTM', 'x/a.css', 'a.scss', 'a.tsx', 'a.vue', 'a.svelte'])
      expect(drawn(path)).toBe('page');
    for (const path of ['a.js', 'a.mjs', 'a.png', 'a.svg', 'a.woff2'])
      expect(drawn(path)).toBe('part');
    for (const path of ['a.go', 'a.md', 'html', 'a.css.md', '.env'])
      expect(drawn(path)).toBe('none');
  });
});
