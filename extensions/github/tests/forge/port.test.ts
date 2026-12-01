import { describe, expect, test } from 'bun:test';
import { capabilityProblems } from '@edgar/core';
import { github } from '../../src/index';
import { fixture, replay } from '../fixtures/replay';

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
});
