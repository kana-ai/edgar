import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sought } from '../../src/program/find.ts';

let top = '';

/**
 * Writes files into the copy.
 * @param files The files with their text.
 */
async function write(files: Readonly<Record<string, string>>): Promise<void> {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(top, file)), { recursive: true });
    await writeFile(join(top, file), text);
  }
}

beforeEach(async () => {
  top = await mkdtemp(join(tmpdir(), 'screenshots-find-'));
  await write({
    'kit/package.json': '{"name":"@m/kit"}',
    'kit/src/Button.tsx': 'x',
    'kit/src/Alone.tsx': 'x',
    'app/package.json':
      '{"scripts":{"build":"x","build-storybook":"y"},"dependencies":{"@m/kit":"*"}}',
    'app/.storybook/preview.ts': `import './global.css'`,
    'app/.storybook/global.css': 'x',
    'app/Button.stories.tsx': `import '@m/kit/Button'`,
    'app/page.tsx': 'x',
  });
});
afterEach(() => rm(top, { recursive: true, force: true }));

describe('sought', () => {
  test('finds the stories of another package that a change reaches', async () => {
    const stories = ['app/Button.stories.tsx'];
    const told = { kind: 'stories', folder: 'app', stories } as const;
    expect(await sought(top, ['kit/src/Button.tsx'])).toEqual(told);
    expect(await sought(top, ['app/.storybook/global.css'])).toEqual(told);
  });

  test('finds the pages when no story is reached', async () => {
    expect(await sought(top, ['app/page.tsx'])).toEqual({ kind: 'build', folder: 'app' });
    await write({ 'app/package.json': '{"scripts":{"build":"x"}}' });
    expect(await sought(top, ['app/Button.stories.tsx'])).toEqual({ kind: 'build', folder: 'app' });
  });
});
