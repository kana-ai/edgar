import { describe, expect, test } from 'bun:test';
import { capabilityProblems, operationId } from '@edgar/core';
import { github } from '../../src/index';
import { reviewLabel } from '../../src/forge/comments';
import { answer, fixture, replay } from '../fixtures/replay';

describe('githubForge', () => {
  test('mounts as a forge that matches the port', async () => {
    const fake = replay([await fixture('forge/refs/ref')]);
    const context = { environment: { GITHUB_TOKEN: 'ghp_token' }, fetch: fake.fetch };
    const mount = github();
    expect(capabilityProblems(mount, context)).toEqual([]);
    const forge = mount.forge?.(context);
    if (forge === undefined || !forge.ok) throw new Error('expected a forge');
    expect(
      await forge.value.head('octo/example', 'edgar/run-1', new AbortController().signal),
    ).toEqual({
      ok: true,
      value: '6dcb09b5b57875f334f61aebed695e2e4193db5e',
    });
  });

  test('names the workflow and code-owner files GitHub reads as its own configuration', () => {
    const context = { environment: { GITHUB_TOKEN: 'ghp_token' }, fetch: replay([]).fetch };
    const forge = github().forge?.(context);
    if (forge === undefined || !forge.ok) throw new Error('expected a forge');
    expect(forge.value.configuration).toEqual(['.github/**', 'CODEOWNERS', '**/CODEOWNERS']);
  });

  test('asks for a review by adding the review label to the pull request and posting one comment', async () => {
    const fake = replay([
      answer(200, [{ id: 1, name: reviewLabel, color: 'ededed' }]),
      answer(200, []),
      answer(201, { id: 9 }),
    ]);
    const context = { environment: { GITHUB_TOKEN: 'ghp_token' }, fetch: fake.fetch };
    const forge = github().forge?.(context);
    if (forge === undefined || !forge.ok) throw new Error('expected a forge');
    const requested = await forge.value.requestReview?.(
      'octo/example',
      42,
      operationId('run-1:review-request', 0),
      new AbortController().signal,
    );
    expect(requested).toEqual({ ok: true, value: undefined });
    expect(reviewLabel).toBe('edgar-review');
    expect(fake.sent[0]).toMatchObject({
      init: { method: 'POST' },
      body: { labels: ['edgar-review'] },
    });
    expect(new URL(fake.sent[0]?.url ?? '').pathname).toBe('/repos/octo/example/issues/42/labels');
    expect(fake.sent.map((sent) => sent.init.method)).toEqual(['POST', 'GET', 'POST']);
  });
});
