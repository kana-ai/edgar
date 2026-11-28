import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editText, fileTools, insideRoot } from '../../src/edgar/tools';

const root = await mkdtemp(join(tmpdir(), 'edgar-tools-'));
await writeFile(join(root, 'a.txt'), 'one two two three');
const outsideFile = join(root, '..', `${root.split('/').at(-1) ?? ''}-outside.txt`);
await writeFile(outsideFile, 'secret');
await symlink(outsideFile, join(root, 'link.txt'));
await symlink(join(root, '..'), join(root, 'up'));
await mkdir(join(root, '.git'));
await writeFile(join(root, '.git', 'config'), '[core]');
const [read, edit] = fileTools(root);
const signal = AbortSignal.timeout(5_000);

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outsideFile, { force: true });
});

describe('the edit tool', () => {
  test('replaces an exact unique match', () => {
    expect(editText('a', 'one two three', 'two', '2')).toEqual({ ok: true, value: 'one 2 three' });
    expect(editText('a', 'a $& b', '$&', '$1')).toEqual({ ok: true, value: 'a $1 b' });
  });

  test.each([
    ['missing', 'four', 'error_edit_no_match'],
    ['empty', '', 'error_edit_no_match'],
    ['repeated', 'two', 'error_edit_ambiguous'],
  ])('refuses a %s match', (_name, before, code) => {
    expect(editText('a.txt', 'one two two three', before, 'x')).toMatchObject({
      ok: false,
      error: { code },
    });
  });

  test('edits a file in the checkout and reads it back', async () => {
    expect(await edit?.call({ path: 'a.txt', before: 'three', after: '3' }, signal)).toEqual({
      ok: true,
      value: 'edited a.txt',
    });
    expect(await read?.call({ path: 'a.txt' }, signal)).toEqual({
      ok: true,
      value: 'one two two 3',
    });
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('one two two 3');
  });

  test.each([
    '../outside.txt',
    '/etc/passwd',
    '.',
    'a/../../x',
    'link.txt',
    'up/a.txt',
    '.git/config',
    'missing.txt',
  ])('refuses the path %p outside the checkout', async (path) => {
    expect(await insideRoot(root, path)).toMatchObject({
      ok: false,
      error: { code: 'error_path_outside' },
    });
  });

  test('never reads or edits through a symlink that leaves the checkout', async () => {
    expect(await read?.call({ path: 'link.txt' }, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_path_outside' },
    });
    expect(
      await edit?.call({ path: 'link.txt', before: 'secret', after: 'gone' }, signal),
    ).toMatchObject({ ok: false, error: { code: 'error_path_outside' } });
    expect(await readFile(outsideFile, 'utf8')).toBe('secret');
  });

  test('refuses an input of the wrong shape', async () => {
    expect(await edit?.call({ path: 'a.txt' }, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_tool_input' },
    });
    expect([read?.readsOnly, edit?.readsOnly]).toEqual([true, false]);
  });
});
