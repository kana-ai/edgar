import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { commit, maximumInlineBytes } from '../../src/forge/commit';
import { answer, fixture, replay } from '../fixtures/replay';

const token = 'ghp_forge_token_never_logged';

const signal = new AbortController().signal;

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

const expectedHead = '6dcb09b5b57875f334f61aebed695e2e4193db5e';

const request = {
  repository: 'octo/example',
  branch: 'edgar/run-1',
  expectedHead,
  message: 'Fix the greeting\n\nSays hello to everyone.',
  files: [
    { path: 'README.md', contents: new TextEncoder().encode('Hello, everyone.\n') },
    { path: 'old.txt', contents: null },
  ],
} as const;

describe('commit', () => {
  test('commits through createCommitOnBranch with the expected head and base64 contents', async () => {
    const { context, sent } = contextWith([await fixture('forge/commit/created')]);
    expect(await commit(context, request, signal)).toEqual({
      ok: true,
      value: { sha: '7638417db6d59f3c431d3e1f261cc637155684cd' },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe('https://api.github.com/graphql');
    expect(sent[0]?.body).toMatchObject({
      variables: {
        input: {
          branch: { repositoryNameWithOwner: 'octo/example', branchName: 'edgar/run-1' },
          expectedHeadOid: expectedHead,
          message: { headline: 'Fix the greeting', body: 'Says hello to everyone.' },
          fileChanges: {
            additions: [{ path: 'README.md', contents: btoa('Hello, everyone.\n') }],
            deletions: [{ path: 'old.txt' }],
          },
        },
      },
    });
  });

  test.each([
    ['its profile name', 'Octo Cat', 'Octo Cat'],
    ['its login when it has no name', null, 'octocat'],
  ])(
    'ends a signed-off commit with the trailer of the account it commits as, under %s',
    async (_case, name, shown) => {
      const account = answer(200, { id: 583231, login: 'octocat', name });
      const { context, sent } = contextWith([account, await fixture('forge/commit/created')]);
      expect(await commit(context, { ...request, signOff: true }, signal)).toMatchObject({
        ok: true,
      });
      expect(sent.map((call) => call.url)).toEqual([
        'https://api.github.com/user',
        'https://api.github.com/graphql',
      ]);
      expect(sent[1]?.body).toMatchObject({
        variables: {
          input: {
            message: {
              headline: 'Fix the greeting',
              body: `Says hello to everyone.\n\nSigned-off-by: ${shown} <583231+octocat@users.noreply.github.com>`,
            },
          },
        },
      });
    },
  );

  test('commits nothing when the account it would sign off as cannot be read', async () => {
    const { context, sent } = contextWith([await fixture('errors/unauthenticated')]);
    const result = await commit(context, { ...request, signOff: true }, signal);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_unauthenticated' } });
    expect(sent.map((call) => call.url)).toEqual(['https://api.github.com/user']);
  });

  test('adds no trailer to a commit that asks for no sign-off', async () => {
    const { context, sent } = contextWith([await fixture('forge/commit/created')]);
    await commit(context, { ...request, signOff: false }, signal);
    expect(JSON.stringify(sent[0]?.body)).not.toContain('Signed-off-by');
  });

  test('maps a moved branch to a permanent conflict', async () => {
    const { context } = contextWith([await fixture('forge/commit/moved')]);
    const result = await commit(context, request, signal);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_github_conflict', kind: 'conflict', retry: 'permanent' },
    });
    expect(JSON.stringify(result)).not.toContain(token);
  });

  test('refuses a returned commit id that is not 40 hex digits', async () => {
    const { context } = contextWith([
      answer(200, { data: { createCommitOnBranch: { commit: { oid: 'not-a-sha' } } } }),
    ]);
    expect(await commit(context, request, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_bad_answer' },
    });
  });

  test('sends a commit with earlier commits under it through the Git Data API, each signed off', async () => {
    const account = answer(200, { id: 583231, login: 'octocat', name: 'Octo Cat' });
    const names = ['base', 'blob', 'tree', 'commit', 'blob', 'tree', 'commit', 'repository'];
    const answers = await Promise.all(names.map((name) => fixture(`forge/commit/${name}`)));
    const { context, sent } = contextWith([
      account,
      ...answers,
      await fixture('forge/commit/swapped'),
    ]);
    const history = [{ message: 'The change', files: [request.files[0]] }];
    const result = await commit(context, { ...request, history, signOff: true }, signal);
    expect(result).toMatchObject({ ok: true });
    const trailer = 'Signed-off-by: Octo Cat <583231+octocat@users.noreply.github.com>';
    expect(sent[4]?.body).toMatchObject({ message: `The change\n\n${trailer}` });
    expect(sent[7]?.body).toMatchObject({
      message: `Fix the greeting\n\nSays hello to everyone.\n\n${trailer}`,
    });
    expect(sent.map((each) => JSON.stringify(each.body ?? '')).join()).not.toContain(
      'createCommitOnBranch',
    );
  });

  test('falls back to the Git Data API above the inline bound', async () => {
    const large = new Uint8Array(maximumInlineBytes);
    const { context, sent } = contextWith([
      await fixture('forge/commit/base'),
      await fixture('forge/commit/blob'),
      await fixture('forge/commit/tree'),
      await fixture('forge/commit/commit'),
      await fixture('forge/commit/repository'),
      await fixture('forge/commit/swapped'),
    ]);
    const files = [{ path: 'large.bin', contents: large }];
    expect(await commit(context, { ...request, files }, signal)).toEqual({
      ok: true,
      value: { sha: '7638417db6d59f3c431d3e1f261cc637155684cd' },
    });
    expect(sent.map((each) => JSON.stringify(each.body ?? '')).join()).not.toContain(
      'createCommitOnBranch',
    );
  });

  test('sends a merge commit through the Git Data API whatever its size, since createCommitOnBranch gives a commit one parent', async () => {
    const { context, sent } = contextWith([
      await fixture('forge/commit/base'),
      await fixture('forge/commit/blob'),
      await fixture('forge/commit/tree'),
      await fixture('forge/commit/commit'),
      await fixture('forge/commit/repository'),
      await fixture('forge/commit/swapped'),
    ]);
    const merge = '9fb037999f264ba9a7fc6274d15fa3ae2ab98312';
    const files = [{ path: 'README.md', contents: new TextEncoder().encode('Hello.\n') }];
    expect(await commit(context, { ...request, files, merge }, signal)).toMatchObject({ ok: true });
    expect(sent.map((each) => JSON.stringify(each.body ?? '')).join()).not.toContain(
      'createCommitOnBranch',
    );
    expect(sent[3]?.body).toMatchObject({ parents: [expectedHead, merge] });
  });

  test('refuses a bad branch name without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await commit(context, { ...request, branch: 'a..b' }, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toHaveLength(0);
  });
});
