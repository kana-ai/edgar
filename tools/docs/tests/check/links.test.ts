import { describe, expect, test } from 'bun:test';
import { anchorsOf, brokenLinks } from '../../src/check/links';

const files = new Set([
  'README.md',
  'docs/guide.md',
  'docs/reference',
  'CONTRIBUTING.md',
  'CHANGELOG.md',
]);
const exists = (path: string): boolean => files.has(path);

describe('anchorsOf', () => {
  test('writes anchors as GitHub does, numbering repeated headings and skipping code', () => {
    const text =
      '# Set it up\n## `edgar runs` (API)\n## Set it up\n```\n# not a heading\n```\n## C++ & Go';
    expect([...anchorsOf(text)]).toEqual(['set-it-up', 'edgar-runs-api', 'set-it-up-1', 'c--go']);
  });
});

describe('brokenLinks', () => {
  const guide = { path: 'docs/guide.md', text: '# Guide\n## Options\n' };

  test('passes links to files, folders and headings that exist, and links to other sites', () => {
    const page = {
      path: 'README.md',
      text: '[g](docs/guide.md#options) [r](docs/reference/) [x](https://example.com/a#b) [self](#top)\n# Top',
    };
    expect(brokenLinks([page, guide], exists)).toEqual([]);
  });

  test('names the file, line and target of a link to a missing file', () => {
    const page = { path: 'docs/guide.md', text: '# Guide\n\nSee [it](../missing.md).' };
    expect(brokenLinks([page], exists)).toMatchObject([
      {
        code: 'error_docs_link_missing',
        message: 'docs/guide.md:3 links to ../missing.md, which does not exist.',
      },
    ]);
  });

  test('names the page and anchor of a link to a missing heading', () => {
    const page = { path: 'README.md', text: '[g](docs/guide.md#setup)' };
    expect(brokenLinks([page, guide], exists).map((each) => [each.code, each.message])).toEqual([
      [
        'error_docs_anchor_missing',
        'README.md:1 links to docs/guide.md#setup, but docs/guide.md has no heading with the anchor setup.',
      ],
    ]);
  });

  test('reads a change entry from the root, where CHANGELOG.md takes it, and ignores links in code', () => {
    const entry = {
      path: 'changes/fix.md',
      text: '[g](docs/guide.md) `[x](nowhere.md)`\n```\n[y](nowhere.md)\n```',
    };
    const readme = { path: 'changes/README.md', text: '[c](../CONTRIBUTING.md)' };
    expect(brokenLinks([entry, readme, guide], exists)).toEqual([]);
  });
});
