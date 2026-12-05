import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { hasPath } from '../../src/forge/contents';
import { answer, fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

/**
 * Builds a forge context over a fake fetcher.
 * @param answers The fetcher's answers, in order.
 * @returns The context and what the fetcher received.
 */
function contextWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  return {
    context: {
      environment: { GITHUB_TOKEN: new Secret('ghp_forge_token_never_logged') },
      fetch: fake.fetch,
    },
    sent: fake.sent,
  };
}

describe('hasPath', () => {
  test('reads a 200 as there, asking for the path on the default branch with each part encoded', async () => {
    const { context, sent } = contextWith([await fixture('forge/contents/file')]);
    expect(
      await hasPath(context, 'octo/example', 'manager/monitor/stats ingest.go', signal),
    ).toEqual({
      ok: true,
      value: true,
    });
    const url = new URL(sent[0]?.url ?? '');
    expect(url.pathname).toBe('/repos/octo/example/contents/manager/monitor/stats%20ingest.go');
    expect(url.search).toBe('');
  });

  test('reads a 404 as not there', async () => {
    const { context } = contextWith([await fixture('errors/missing')]);
    expect(await hasPath(context, 'octo/example', 'missing.go', signal)).toEqual({
      ok: true,
      value: false,
    });
  });

  test('passes any other failure through, so the caller can tell it from a missing path', async () => {
    const { context } = contextWith([
      answer(403, { message: 'Resource not accessible by integration' }),
    ]);
    expect(await hasPath(context, 'octo/example', 'main.go', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_denied' },
    });
  });

  test.each(['/etc/passwd', '../secret', 'a/../b', 'a//b', ''])(
    'refuses the path %p and sends nothing',
    async (path) => {
      const { context, sent } = contextWith([]);
      expect(await hasPath(context, 'octo/example', path, signal)).toMatchObject({
        ok: false,
        error: { code: 'error_github_name_invalid' },
      });
      expect(sent).toEqual([]);
    },
  );
});
