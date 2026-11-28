import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { pullRequestState } from '../../src/feeder/pulls';
import { answer, fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

/**
 * Reads a pull request's state through a fake fetcher.
 * @param answers The fetcher's answers.
 * @param target The pull request.
 * @returns The result and what was sent.
 */
async function read(answers: readonly Response[], target = 'octocat/Hello-World#598') {
  const fake = replay(answers);
  const result = await pullRequestState(
    { environment: { GITHUB_TOKEN: new Secret('ghp_token') }, fetch: fake.fetch },
    target,
    signal,
  );
  return { result, sent: fake.sent };
}

describe('pullRequestState', () => {
  test.each([
    ['pulls/open', 'open'],
    ['pulls/closed', 'closed'],
    ['pulls/merged', 'merged'],
  ] as const)('reads the captured %s pull request as %s', async (name, state) => {
    const { result, sent } = await read([await fixture(name)]);
    expect(result).toEqual({ ok: true, value: state });
    expect(new URL(sent[0]?.url ?? '').pathname).toBe('/repos/octocat/Hello-World/pulls/598');
  });

  test('refuses a target that is not owner/name#number without calling GitHub', async () => {
    const { result, sent } = await read([], 'octocat/Hello-World');
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_target_invalid' } });
    expect(sent).toHaveLength(0);
  });

  test('maps an answer of the wrong shape to a bad answer', async () => {
    const { result } = await read([answer(200, { state: 'draft', merged_at: null })]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_bad_answer' } });
  });

  test('passes a vendor failure through', async () => {
    const { result } = await read([await fixture('errors/missing')]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_not_found' } });
  });
});
