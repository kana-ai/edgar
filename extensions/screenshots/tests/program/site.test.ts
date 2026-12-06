import { describe, expect, test } from 'bun:test';
import type { Found } from '../../src/program/shapes.ts';
import { drawn, siteOf } from '../../src/program/site.ts';

/**
 * Names a folder that builds its pages, as the find program finds it.
 * @param folder The folder.
 * @returns What was found.
 */
const builds = (folder: string): Found => ({ kind: 'build', folder });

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

  test('counts a script, a picture or a build setting of a built folder wherever the folder has the files of a page', () => {
    const files = ['app/package.json', 'app/src/a.tsx', 'app/src/a.ts', 'app/server/b.ts'];
    const built = builds('app');
    expect(siteOf(files, ['app/src/a.ts'], ['app'])).toEqual(built);
    expect(siteOf(files, ['app/src/gone.js'], ['app'])).toEqual(built);
    expect(siteOf(files, ['app/server/b.ts'], ['app'])).toEqual(built);
    expect(siteOf(files, ['app/c.ts'], ['app'])).toEqual(built);
    expect(siteOf(files, ['app/vite.config.ts'], ['app'])).toEqual(built);
    expect(siteOf(files, ['app/package.json'], ['app'])).toEqual(built);
    expect(siteOf(files, ['app/.storybook/preview.ts'], ['app'])).toEqual(built);
    expect(siteOf(['api/package.json', 'api/a.ts'], ['api/a.ts'], ['api'])).toEqual({
      kind: 'none',
    });
    expect(siteOf(files, ['app/public/logo.svg'], ['app'])).toEqual(built);
    expect(siteOf(['app/package.json'], ['app/logo.svg'], ['app'])).toEqual({ kind: 'none' });
    expect(siteOf(['index.html', 'a.ts'], ['a.ts'], [])).toEqual({ kind: 'none' });
  });

  test('counts a file of a package that a folder of pages uses as drawing that folder', () => {
    const files = ['apps/web/package.json', 'apps/web/src/a.tsx', 'packages/format/package.json'];
    const users = new Map([
      ['packages/format', ['apps/web']],
      ['packages/tokens', ['apps/web']],
    ]);
    const built = builds('apps/web');
    const builders = ['apps/web', 'packages/format'];
    expect(siteOf(files, ['packages/format/src/price.ts'], builders, users)).toEqual(built);
    expect(siteOf(files, ['packages/tokens/color.json'], builders, users)).toEqual(built);
    expect(siteOf(files, ['packages/api/src/a.ts'], builders, users)).toEqual({ kind: 'none' });
    const unpaged = new Map([['packages/format', ['apps/api']]]);
    expect(siteOf(files, ['packages/format/src/price.ts'], builders, unpaged)).toEqual({
      kind: 'none',
    });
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

  test('takes the templates a server fills and every style sheet as the files of a page', () => {
    const templates = ['a.hbs', 'a.handlebars', 'a.ejs', 'a.pug', 'a.njk', 'a.liquid', 'a.erb'];
    const more = ['a.haml', 'a.twig', 'a.mustache', 'a.jinja', 'a.j2', 'a.gohtml', 'a.tmpl'];
    const others = ['a.cshtml', 'a.razor', 'a.heex', 'a.jsp', 'views/a.blade.php', 'a.mdx'];
    const styles = ['a.styl', 'a.pcss', 'a.sass', 'a.less'];
    for (const path of [...templates, ...more, ...others, ...styles])
      expect(drawn(path)).toBe('page');
    expect(drawn('a.php')).toBe('none');
    for (const path of ['views/home.php', 'resources/views/a/b.php', 'templates/x.php'])
      expect(drawn(path)).toBe('page');
  });

  test('takes the settings of a build, a framework and a design as what a page may be made of', () => {
    const frameworks = ['vite.config.ts', 'web/next.config.mjs', 'astro.config.mjs'];
    const builds = ['svelte.config.js', 'angular.json', 'webpack.config.cjs', 'nuxt.config.ts'];
    const styles = ['tailwind.config.ts', 'postcss.config.cjs', '.storybook/main.ts'];
    const designs = ['package.json', 'tsconfig.app.json', 'tokens.json', 'src/tokens/color.json'];
    for (const path of [...frameworks, ...builds, ...styles, ...designs])
      expect(drawn(path)).toBe('part');
    for (const path of ['vitest.config.ts', 'data.json', 'a.config.go'])
      expect(drawn(path)).not.toBe('part');
  });
});
