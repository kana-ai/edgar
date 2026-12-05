import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { fileText } from '../../src/forge/contents';
import { answer, captured, fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

/**
 * Builds a forge context over a fake fetcher.
 * @param answers The fetcher's answers, in order.
 * @returns The context and what the fetcher received.
 */
function contextWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  const environment = { GITHUB_TOKEN: new Secret('ghp_forge_token_never_logged') };
  return { context: { environment, fetch: fake.fetch }, sent: fake.sent };
}

describe('fileText', () => {
  test('decodes a file on the default branch, asking for its path with each part encoded', async () => {
    const { context, sent } = contextWith([await fixture('forge/contents/file')]);
    const read = await fileText(context, 'octo/example', 'docs/the README', signal);
    expect(read).toEqual({ ok: true, value: 'Hello World!\n' });
    const url = new URL(sent[0]?.url ?? '');
    expect(url.pathname).toBe('/repos/octo/example/contents/docs/the%20README');
    expect(url.search).toBe('');
  });

  test('reads a 404, a folder and a file past 1 MiB as no file', async () => {
    const file = await captured('forge/contents/file');
    const { context } = contextWith([
      await fixture('errors/missing'),
      answer(200, [file.body]),
      answer(200, { type: 'file', size: 2_000_000, encoding: 'none', content: '' }),
    ]);
    for (const path of ['missing.go', 'src', 'big.json'])
      expect(await fileText(context, 'octo/example', path, signal)).toEqual({
        ok: true,
        value: undefined,
      });
  });

  test('passes any other failure through, so the caller can tell it from a missing file', async () => {
    const { context } = contextWith([
      answer(403, { message: 'Resource not accessible by integration' }),
    ]);
    expect(await fileText(context, 'octo/example', 'main.go', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_denied' },
    });
  });

  test.each(['/etc/passwd', '../secret', 'a/../b', 'a//b', ''])(
    'refuses the path %p and sends nothing',
    async (path) => {
      const { context, sent } = contextWith([]);
      expect(await fileText(context, 'octo/example', path, signal)).toMatchObject({
        ok: false,
        error: { code: 'error_github_name_invalid' },
      });
      expect(sent).toEqual([]);
    },
  );
});
