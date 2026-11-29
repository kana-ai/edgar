import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { contains } from '../../src/forge/compare';
import { fixture, replay } from '../fixtures/replay';

const token = 'ghp_forge_token_never_logged';

const signal = new AbortController().signal;

const fix = '6dcb09b5b57875f334f61aebed695e2e4193db5e';

const build = 'aa218f56b14c9653891f9e74264a383fa43fefbd';

/**
 * Builds a forge context over a fake fetcher.
 * @param answers The fetcher's answers, in order.
 * @returns The context and what the fetcher received.
 */
function contextWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  return {
    context: { environment: { GITHUB_TOKEN: new Secret(token) }, fetch: fake.fetch },
    sent: fake.sent,
  };
}

describe('contains', () => {
  test.each([
    ['ahead', true],
    ['identical', true],
    ['behind', false],
    ['diverged', false],
  ] as const)('reads a build %s of the fix as %p', async (name, held) => {
    const { context, sent } = contextWith([await fixture(`forge/compare/${name}`)]);
    expect(await contains(context, 'octo/example', fix, build, signal)).toEqual({
      ok: true,
      value: held,
    });
    const url = new URL(sent[0]?.url ?? '');
    expect(url.pathname).toBe(`/repos/octo/example/compare/${fix}...${build}`);
    expect(url.searchParams.get('per_page')).toBe('1');
  });

  test('passes a commit GitHub does not know through as a permanent not found', async () => {
    const { context } = contextWith([await fixture('errors/missing')]);
    expect(await contains(context, 'octo/example', fix, build, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_not_found', retry: 'permanent' },
    });
  });

  test('refuses a commit that is not a full sha without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await contains(context, 'octo/example', 'main', build, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(await contains(context, 'octo/example', fix, '../evil', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toHaveLength(0);
  });
});
