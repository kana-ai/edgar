import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { commitByTree } from '../../src/forge/tree';
import { answer, captured, fixture, replay } from '../fixtures/replay';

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

const fields = z.record(z.string(), z.unknown());

const request = {
  repository: 'octo/example',
  branch: 'edgar/run-1',
  expectedHead,
  message: 'Add the large file',
  files: [
    { path: 'large.bin', contents: new Uint8Array([1, 2, 3]) },
    { path: 'old.txt', contents: null },
  ],
} as const;

/**
 * Loads the captured answers of a whole Git Data commit, in order.
 * @returns The base commit, blob, tree, new commit, branch read and moved ref answers.
 */
async function gitData(): Promise<Response[]> {
  const names = [
    'commit/base',
    'commit/blob',
    'commit/tree',
    'commit/commit',
    'refs/ref',
    'commit/updated',
  ];
  return Promise.all(names.map((name) => fixture(`forge/${name}`)));
}

describe('commitByTree', () => {
  test('builds blobs, a tree on the expected head, a commit on it, then moves the ref without force', async () => {
    const { context, sent } = contextWith(await gitData());
    expect(await commitByTree(context, request, signal)).toEqual({
      ok: true,
      value: { sha: '7638417db6d59f3c431d3e1f261cc637155684cd' },
    });
    expect(sent.map((each) => `${each.init.method} ${new URL(each.url).pathname}`)).toEqual([
      `GET /repos/octo/example/git/commits/${expectedHead}`,
      'POST /repos/octo/example/git/blobs',
      'POST /repos/octo/example/git/trees',
      'POST /repos/octo/example/git/commits',
      'GET /repos/octo/example/git/ref/heads/edgar/run-1',
      'PATCH /repos/octo/example/git/refs/heads/edgar/run-1',
    ]);
    expect(sent.map((each) => each.body)).toEqual([
      undefined,
      { content: 'AQID', encoding: 'base64' },
      {
        base_tree: '9fb037999f264ba9a7fc6274d15fa3ae2ab98312',
        tree: [
          {
            path: 'large.bin',
            mode: '100644',
            type: 'blob',
            sha: '3a0f86fb8db8eea7ccbb9a95f325ddbedfb25e15',
          },
          { path: 'old.txt', mode: '100644', type: 'blob', sha: null },
        ],
      },
      {
        message: 'Add the large file',
        tree: 'cd8274d15fa3ae2ab983129fb037999f264ba9a7',
        parents: [expectedHead],
      },
      undefined,
      { sha: '7638417db6d59f3c431d3e1f261cc637155684cd', force: false },
    ]);
  });

  test("makes a merge commit whose parents are the expected head and the merged commit, on the merged commit's tree, and moves the ref without force", async () => {
    const merge = 'aa218f56b14c9653891f9e74264a383fa43fefbd';
    const { context, sent } = contextWith(await gitData());
    expect(await commitByTree(context, { ...request, merge }, signal)).toMatchObject({ ok: true });
    expect(sent.map((each) => `${each.init.method} ${new URL(each.url).pathname}`)).toEqual([
      `GET /repos/octo/example/git/commits/${merge}`,
      'POST /repos/octo/example/git/blobs',
      'POST /repos/octo/example/git/trees',
      'POST /repos/octo/example/git/commits',
      'GET /repos/octo/example/git/ref/heads/edgar/run-1',
      'PATCH /repos/octo/example/git/refs/heads/edgar/run-1',
    ]);
    expect(sent[3]?.body).toMatchObject({ parents: [expectedHead, merge] });
    expect(sent[5]?.body).toEqual({
      sha: '7638417db6d59f3c431d3e1f261cc637155684cd',
      force: false,
    });
  });

  test('maps a ref update that is not a fast forward to a permanent conflict', async () => {
    const answers = await gitData();
    answers[5] = await fixture('forge/commit/behind');
    const { context } = contextWith(answers);
    const result = await commitByTree(context, request, signal);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_github_conflict', kind: 'conflict', retry: 'permanent' },
    });
    expect(JSON.stringify(result)).not.toContain(token);
  });

  test.each([
    ['the branch was deleted', null],
    [
      'the author force-pushed it back to an older commit',
      'aa218f56b14c9653891f9e74264a383fa43fefbd',
    ],
  ])(
    'refuses to move the branch when it is no longer at the expected head, as when %s, and never sends the move',
    async (_name, moved) => {
      const answers = await gitData();
      const found = await captured('forge/refs/ref');
      const body = fields.parse(found.body);
      answers[4] =
        moved === null
          ? await fixture('errors/missing')
          : answer(
              found.status,
              { ...body, object: { ...fields.parse(body['object']), sha: moved } },
              found.headers,
            );
      const { context, sent } = contextWith(answers);
      expect(await commitByTree(context, request, signal)).toMatchObject({
        ok: false,
        error: { code: 'error_github_conflict', kind: 'conflict', retry: 'permanent' },
      });
      expect(sent.map((each) => each.init.method)).not.toContain('PATCH');
    },
  );

  test.each([
    ['base', 0, 1],
    ['blob', 1, 2],
    ['tree', 2, 3],
    ['commit', 3, 4],
    ['updated', 5, 6],
  ] as const)(
    'refuses a %s answer whose sha is not 40 hex digits and stops there',
    async (name, index, calls) => {
      const answers = await gitData();
      const found = await captured(`forge/commit/${name}`);
      const body =
        name === 'updated'
          ? { ...fields.parse(found.body), object: { sha: 'abc' } }
          : { ...fields.parse(found.body), sha: 'ABC' };
      answers[index] = answer(found.status, body, found.headers);
      const { context, sent } = contextWith(answers);
      expect(await commitByTree(context, request, signal)).toMatchObject({
        ok: false,
        error: { code: 'error_github_bad_answer' },
      });
      expect(sent).toHaveLength(calls);
    },
  );
});
