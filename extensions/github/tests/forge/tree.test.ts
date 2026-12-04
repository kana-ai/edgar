import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { commitByTree, commitOf } from '../../src/forge/tree';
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
 * @returns The base commit, blob, tree, new commit, repository id and branch move answers.
 */
async function gitData(): Promise<Response[]> {
  const names = ['base', 'blob', 'tree', 'commit', 'repository', 'swapped'];
  return Promise.all(names.map((name) => fixture(`forge/commit/${name}`)));
}

const madeSha = '7638417db6d59f3c431d3e1f261cc637155684cd';

/** The calls a whole Git Data commit sends, after its base commit read. */
const writes = [
  'POST /repos/octo/example/git/blobs',
  'POST /repos/octo/example/git/trees',
  'POST /repos/octo/example/git/commits',
  'POST /graphql',
  'POST /graphql',
];

describe('commitByTree', () => {
  test('builds blobs, a tree on the expected head, a commit on it, then moves the branch only from the expected head', async () => {
    const { context, sent } = contextWith(await gitData());
    expect(await commitByTree(context, request, signal)).toEqual({
      ok: true,
      value: { sha: madeSha },
    });
    expect(sent.map((each) => `${each.init.method} ${new URL(each.url).pathname}`)).toEqual([
      `GET /repos/octo/example/git/commits/${expectedHead}`,
      ...writes,
    ]);
    expect(sent.slice(0, 4).map((each) => each.body)).toEqual([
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
    ]);
    expect(sent[4]?.body).toMatchObject({ variables: { owner: 'octo', name: 'example' } });
    expect(sent[5]?.body).toMatchObject({
      variables: {
        input: {
          repositoryId: 'R_kgDOABCDEF',
          refUpdates: [
            {
              name: 'refs/heads/edgar/run-1',
              beforeOid: expectedHead,
              afterOid: madeSha,
              force: false,
            },
          ],
        },
      },
    });
  });

  test('keeps an executable file executable in the tree', async () => {
    const { context, sent } = contextWith(await gitData());
    const executable = {
      ...request,
      files: [{ path: 'run.sh', contents: new Uint8Array([1, 2, 3]), executable: true }],
    };
    expect(await commitByTree(context, executable, signal)).toMatchObject({ ok: true });
    expect(sent[2]?.body).toMatchObject({ tree: [{ path: 'run.sh', mode: '100755' }] });
  });

  test("makes a merge commit whose parents are the expected head and the merged commit, on the merged commit's tree, and moves the branch only from the expected head", async () => {
    const merge = 'aa218f56b14c9653891f9e74264a383fa43fefbd';
    const { context, sent } = contextWith(await gitData());
    expect(await commitByTree(context, { ...request, merge }, signal)).toMatchObject({ ok: true });
    expect(sent.map((each) => `${each.init.method} ${new URL(each.url).pathname}`)).toEqual([
      `GET /repos/octo/example/git/commits/${merge}`,
      ...writes,
    ]);
    expect(sent[3]?.body).toMatchObject({ parents: [expectedHead, merge] });
    expect(sent[5]?.body).toMatchObject({
      variables: { input: { refUpdates: [{ beforeOid: expectedHead, afterOid: madeSha }] } },
    });
  });

  test('lays the earlier commits first, each on the one before, and moves the branch once, to the top commit', async () => {
    const names = [
      'base',
      'blob',
      'tree',
      'commit',
      'blob',
      'tree',
      'commit',
      'repository',
      'swapped',
    ];
    const answers = await Promise.all(names.map((name) => fixture(`forge/commit/${name}`)));
    const { context, sent } = contextWith(answers);
    const earlier = { message: 'The change', files: [request.files[0]] };
    expect(await commitByTree(context, { ...request, history: [earlier] }, signal)).toEqual({
      ok: true,
      value: { sha: madeSha },
    });
    expect(sent.map((each) => `${each.init.method} ${new URL(each.url).pathname}`)).toEqual([
      `GET /repos/octo/example/git/commits/${expectedHead}`,
      ...writes.slice(0, 3),
      ...writes,
    ]);
    expect(sent[3]?.body).toMatchObject({ message: 'The change', parents: [expectedHead] });
    expect(sent[5]?.body).toMatchObject({ base_tree: 'cd8274d15fa3ae2ab983129fb037999f264ba9a7' });
    expect(sent[6]?.body).toMatchObject({ message: 'Add the large file', parents: [madeSha] });
    expect(sent.filter((each) => new URL(each.url).pathname === '/graphql')).toHaveLength(2);
    expect(sent[8]?.body).toMatchObject({
      variables: { input: { refUpdates: [{ beforeOid: expectedHead, afterOid: madeSha }] } },
    });
  });

  test.each(['stale', 'rejected'])(
    'maps the captured %s branch move to a permanent conflict, without the token',
    async (name) => {
      const answers = await gitData();
      answers[5] = await fixture(`forge/commit/${name}`);
      const { context } = contextWith(answers);
      const result = await commitByTree(context, request, signal);
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'error_github_conflict', kind: 'conflict', retry: 'permanent' },
      });
      expect(JSON.stringify(result)).not.toContain(token);
    },
  );

  test.each([
    ['base', 0, 1],
    ['blob', 1, 2],
    ['tree', 2, 3],
    ['commit', 3, 4],
  ] as const)(
    'refuses a %s answer whose sha is not 40 hex digits and stops there',
    async (name, index, calls) => {
      const answers = await gitData();
      const found = await captured(`forge/commit/${name}`);
      const body = { ...fields.parse(found.body), sha: 'ABC' };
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

describe('commitOf', () => {
  test('reads the parents and the message of a commit from its captured answer', async () => {
    const { context, sent } = contextWith([await fixture('forge/commit/base')]);
    expect(await commitOf(context, 'octo/example', expectedHead, signal)).toEqual({
      ok: true,
      value: {
        parents: ['aa218f56b14c9653891f9e74264a383fa43fefbd'],
        message: 'Start the greeting',
      },
    });
    expect(new URL(sent[0]?.url ?? '').pathname).toBe(
      `/repos/octo/example/git/commits/${expectedHead}`,
    );
  });

  test('refuses a commit that is not 40 hex digits without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await commitOf(context, 'octo/example', 'not-a-sha', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toEqual([]);
  });
});
