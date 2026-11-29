import { describe, expect, test } from 'bun:test';
import { forbiddenEntries, type Entry } from '../../src/plan/check';

describe('forbiddenEntries', () => {
  test('passes the binaries, the web server with its modules, the host files and the skills', () => {
    expect(
      forbiddenEntries([
        { path: 'bin/edgar', kind: 'file' },
        { path: 'web/apps/web/server.js', kind: 'file' },
        { path: 'web/node_modules/next/dist/index.d.ts', kind: 'file' },
        { path: 'web/node_modules/next/src/index.ts', kind: 'file' },
        {
          path: 'web/apps/web/node_modules/next',
          kind: 'link',
          target: '../../../node_modules/.bun/next/node_modules/next',
        },
        { path: 'host/edgar-session-run', kind: 'file' },
        { path: 'skills/edgar/SKILL.md', kind: 'file' },
        { path: 'VERSION', kind: 'file' },
      ]),
    ).toEqual([]);
  });

  test('names every secret, test, source, stray node_modules and escaping link', () => {
    expect(
      forbiddenEntries([
        { path: 'web/apps/web/.env', kind: 'file' },
        { path: 'web/apps/web/.env.production', kind: 'file' },
        { path: 'skills/edgar/tests', kind: 'directory' },
        { path: 'web/apps/web/page.test.js', kind: 'file' },
        { path: 'host/main.ts', kind: 'file' },
        { path: 'host/node_modules/x/index.js', kind: 'file' },
        {
          path: 'web/node_modules/next',
          kind: 'link',
          target: '/home/builder/repo/node_modules/next',
        },
        { path: 'web/node_modules/react', kind: 'link', target: '../../../outside' },
      ]),
    ).toEqual([
      'web/apps/web/.env (an environment file)',
      'web/apps/web/.env.production (an environment file)',
      'skills/edgar/tests (a tests folder)',
      'web/apps/web/page.test.js (a test file)',
      'host/main.ts (a source file)',
      'host/node_modules/x/index.js (node_modules outside the web server)',
      'web/node_modules/next (a link that leaves the release)',
      'web/node_modules/react (a link that leaves the release)',
    ]);
  });
});

describe('a package that ships its sources', () => {
  test('keeps its source files, and still refuses tests, environment files and links that leave it', () => {
    const entries: readonly Entry[] = [
      { path: 'package/src/index.ts', kind: 'file' },
      { path: 'package/src/client/mapping.test.ts', kind: 'file' },
      { path: 'package/.env', kind: 'file' },
      { path: 'package/src/out', kind: 'link', target: '../../../etc' },
    ];
    expect(forbiddenEntries(entries, 'sources')).toEqual([
      'package/src/client/mapping.test.ts (a test file)',
      'package/.env (an environment file)',
      'package/src/out (a link that leaves the release)',
    ]);
  });
});
