import { describe, expect, test } from 'bun:test';
import type { Compared } from '../../src/evidence/compare';
import { shown } from '../../src/evidence/section';

const one = new Uint8Array([1]);

/**
 * Builds a compared page.
 * @param path Its path.
 * @param given What differs from a changed page.
 * @returns The page.
 */
function page(path: string, given: Partial<Compared> = {}): Compared {
  return {
    path,
    outcome: 'changed',
    before: one,
    after: one,
    withheld: null,
    status: 200,
    lost: [],
    errors: 0,
    ...given,
  };
}

describe('shown', () => {
  test('puts the two pictures of a changed page side by side', () => {
    const evidence = shown([page('/'), page('/a', { outcome: 'same' })], false);
    expect(evidence.section).toBe(
      [
        '### Screenshots',
        '',
        '1 of 2 pages looks different.',
        '',
        '`/` changed',
        '',
        '| Before | After |',
        '| --- | --- |',
        '| ![Before: /](evidence:before-1.png) | ![After: /](evidence:after-1.png) |',
      ].join('\n'),
    );
    expect(evidence.files).toEqual([
      { name: 'before-1.png', contents: one },
      { name: 'after-1.png', contents: one },
    ]);
  });

  test('shows a new page alone and a removed one as it was', () => {
    const { section, files } = shown(
      [
        page('/n', { outcome: 'new', before: undefined }),
        page('/r', { outcome: 'removed', after: undefined }),
      ],
      false,
    );
    expect(section).toContain('`/n` is new\n\n![After: /n](evidence:after-1.png)');
    expect(section).toContain('`/r` is gone\n\n![Before: /r](evidence:before-2.png)');
    expect(files.map((file) => file.name)).toEqual(['after-1.png', 'before-2.png']);
  });

  test('shows a page that had no picture before as that', () => {
    const { section } = shown([page('/d', { outcome: 'drawn', before: undefined })], false);
    expect(section).toContain('`/d` had no picture before\n\n![After: /d](evidence:after-1.png)');
  });

  test('says when a page asks for a sign-in', () => {
    const pages = [page('/', { outcome: 'unseen', withheld: 'login', status: 200 })];
    expect(shown(pages, false).section).toContain('`/` has no picture: it asks for a sign-in.');
  });

  test('says no page looks different when none does', () => {
    const { section, files } = shown([page('/', { outcome: 'same' })], false);
    expect(section).toBe('### Screenshots\n\nThe page looked at looks the same as before.');
    expect(files).toEqual([]);
    expect(
      shown([page('/', { outcome: 'same' }), page('/a', { outcome: 'same' })], false).section,
    ).toContain('None of the 2 pages looked at looks different.');
  });

  test('says nothing when no page was found', () => {
    expect(shown([], false)).toEqual({ section: '', files: [] });
  });

  test('names each page with no picture, with why', () => {
    const { section } = shown(
      [
        page('/b', { outcome: 'broken', withheld: 'status', status: 500, after: undefined }),
        page('/l', { outcome: 'unseen', withheld: 'late', before: undefined, after: undefined }),
        page('/c', {
          outcome: 'unseen',
          withheld: 'credential',
          before: undefined,
          after: undefined,
        }),
        page('/u', { outcome: 'unstable' }),
      ],
      false,
    );
    expect(section).toContain('- `/b` had a picture before and has none now: it answered 500.');
    expect(section).toContain('- `/l` has no picture: it was not ready in time.');
    expect(section).toContain(
      '- `/c` has no picture: its text holds what looks like a credential.',
    );
    expect(section).toContain('- `/u` was not compared: two looks at the base commit differ.');
  });

  test('counts the pages that never have a picture in one line, not one line each', () => {
    const none = { outcome: 'unseen', before: undefined, after: undefined } as const;
    const { section } = shown(
      [
        page('/same', { outcome: 'same' }),
        page('/t1.html', { ...none, withheld: 'template' }),
        page('/t2.html', { ...none, withheld: 'template' }),
        page('/empty.html', { ...none, withheld: 'blank' }),
        page('/l', { ...none, withheld: 'late' }),
      ],
      false,
    );
    expect(section).toBe(
      [
        '### Screenshots',
        '',
        'None of the 2 pages looked at looks different.',
        '',
        '- `/l` has no picture: it was not ready in time.',
        '- 3 pages not counted: templates a server fills, or empty, so they never have a picture.',
      ].join('\n'),
    );
  });

  test('says no page can have a picture when every one is a template', () => {
    const template = { outcome: 'unseen', withheld: 'template', before: undefined } as const;
    expect(shown([page('/a.html', template)], false).section).toBe(
      [
        '### Screenshots',
        '',
        'No page this change reaches can have a picture.',
        '',
        '- 1 page not counted: templates a server fills, or empty, so they never have a picture.',
      ].join('\n'),
    );
  });

  test('says what a shown page could not load, and that its scripts failed', () => {
    const { section } = shown(
      [page('/', { lost: ['cdn.example.com/x.css', '/a.js'], errors: 2 })],
      false,
    );
    expect(section).toContain('- `/` could not load `cdn.example.com/x.css`, `/a.js`.');
    expect(section).toContain('- `/`: its scripts threw 2 errors.');
  });

  test('says a difference seen once may be chance, and that pages were left out', () => {
    const { section } = shown([page('/', { outcome: 'unconfirmed' })], true);
    expect(section).toContain('`/` changed, but the base commit was looked at only once');
    expect(section).toContain('- More pages than these exist; the rest were not looked at.');
  });

  test('shows at most ten pages with pictures and says how many more there are', () => {
    const { section, files } = shown(
      Array.from({ length: 13 }, (_, index) => page(`/p${index}`)),
      false,
    );
    expect(files).toHaveLength(20);
    expect(section).toContain('- 3 more pages look different and are not shown.');
  });

  test('keeps the section within its limit, and marks from a page out of its text', () => {
    const lost = Array.from({ length: 5 }, (_, index) => `${index}${'y'.repeat(99)}`);
    const long = Array.from({ length: 40 }, (_, index) =>
      page(`/${index}${'x'.repeat(290)}`, { lost, errors: 3 }),
    );
    const cut = shown(long, true);
    expect(cut.section.length).toBeLessThanOrEqual(8000);
    expect(cut.files).toHaveLength(20);
    for (const file of cut.files) expect(cut.section).toContain(`(evidence:${file.name})`);
    const { section } = shown([page('/a](http://x)|`@name', { lost: ['`x`|\n# y'] })], false);
    expect(section).not.toContain('](http');
    expect(section).not.toContain('@name');
    expect(section).not.toContain('# y');
  });
});
