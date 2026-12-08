import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import {
  close,
  editBody,
  findPull,
  label,
  open,
  pull,
  ready,
  toDraft,
} from '../../src/forge/pulls';
import { z } from 'zod';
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

const draft = {
  number: 42,
  url: 'https://github.com/octo/example/pull/42',
  head: 'edgar/run-1',
  headSha: '7638417db6d59f3c431d3e1f261cc637155684cd',
  headRepository: 'octo/example',
  author: '1000001',
  base: 'main',
  draft: true,
  state: 'open',
  mergeable: 'unknown',
} as const;

describe('pull', () => {
  test.each([
    ['open', 43, 'open', 'edgar/run-2'],
    ['closed', 44, 'closed', 'edgar/run-3'],
    ['merged', 45, 'merged', 'edgar/run-4'],
  ] as const)('reads the captured %s pull request', async (name, number, state, head) => {
    const { context, sent } = contextWith([await fixture(`forge/pulls/${name}`)]);
    expect(await pull(context, 'octo/example', number, signal)).toMatchObject({
      ok: true,
      value: { number, state, head, draft: false },
    });
    expect(new URL(sent[0]?.url ?? '').pathname).toBe(`/repos/octo/example/pulls/${number}`);
  });

  test('gives a merged pull request the commit it merged as, and an open or closed one none', async () => {
    const merged = contextWith([await fixture('forge/pulls/merged')]).context;
    const open = contextWith([await fixture('forge/pulls/open')]).context;
    const closed = contextWith([await fixture('forge/pulls/closed')]).context;
    expect(await pull(merged, 'octo/example', 45, signal)).toMatchObject({
      ok: true,
      value: { mergeCommit: '7638417db6d59f3c431d3e1f261cc637155684cd' },
    });
    for (const context of [open, closed]) {
      const read = await pull(context, 'octo/example', 43, signal);
      expect(read.ok && 'mergeCommit' in read.value).toBe(false);
    }
  });

  test('reads the mergeable fields: a dirty pull request conflicts, a clean one merges, and null is unknown, never a conflict', async () => {
    const conflicting = contextWith([await fixture('forge/pulls/conflicting')]).context;
    const computing = contextWith([await fixture('forge/pulls/open')]).context;
    const found = await captured('forge/pulls/open');
    const body = { ...z.record(z.string(), z.unknown()).parse(found.body), mergeable: true };
    const clean = contextWith([answer(200, { ...body, mergeable_state: 'clean' })]).context;
    expect(await pull(conflicting, 'octo/example', 46, signal)).toMatchObject({
      ok: true,
      value: { state: 'open', mergeable: 'conflicting' },
    });
    expect(await pull(computing, 'octo/example', 43, signal)).toMatchObject({
      ok: true,
      value: { state: 'open', mergeable: 'unknown' },
    });
    expect(await pull(clean, 'octo/example', 43, signal)).toMatchObject({
      ok: true,
      value: { mergeable: 'mergeable' },
    });
  });

  test('reads whether the base repository is private, and leaves it out when GitHub does not say', async () => {
    const found = await captured('forge/pulls/open');
    const body = z.record(z.string(), z.unknown()).parse(found.body);
    const based = (shown: boolean) => ({
      ...body,
      base: { ref: 'main', repo: { full_name: 'octo/example', private: shown } },
    });
    const hidden = contextWith([answer(200, based(true))]).context;
    const shown = contextWith([answer(200, based(false))]).context;
    const silent = contextWith([await fixture('forge/pulls/open')]).context;
    expect(await pull(hidden, 'octo/example', 43, signal)).toMatchObject({
      ok: true,
      value: { private: true },
    });
    expect(await pull(shown, 'octo/example', 43, signal)).toMatchObject({
      ok: true,
      value: { private: false },
    });
    const read = await pull(silent, 'octo/example', 43, signal);
    expect(read.ok && 'private' in read.value).toBe(false);
  });

  test("reads the head's repository and the author's id, and leaves them out for a deleted fork or account", async () => {
    const found = await captured('forge/pulls/open');
    const body = z.record(z.string(), z.unknown()).parse(found.body);
    const head = z.record(z.string(), z.unknown()).parse(body['head']);
    const gone = contextWith([answer(200, { ...body, head: { ...head, repo: null }, user: null })]);
    const named = contextWith([await fixture('forge/pulls/open')]).context;
    expect(await pull(named, 'octo/example', 43, signal)).toMatchObject({
      ok: true,
      value: { headRepository: 'octo/example', author: '1000001' },
    });
    const read = await pull(gone.context, 'octo/example', 43, signal);
    expect(read.ok && ['headRepository' in read.value, 'author' in read.value]).toEqual([
      false,
      false,
    ]);
  });

  test('reads the branch the pull request goes into', async () => {
    const { context } = contextWith([await fixture('forge/pulls/open')]);
    expect(await pull(context, 'octo/example', 43, signal)).toMatchObject({
      ok: true,
      value: { base: 'main' },
    });
  });

  test('maps a missing pull request to a permanent not found', async () => {
    const { context } = contextWith([await fixture('errors/missing')]);
    expect(await pull(context, 'octo/example', 9, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_not_found', retry: 'permanent' },
    });
  });

  test('refuses a pull number that is not positive without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await pull(context, 'octo/example', 0, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toHaveLength(0);
  });
});

describe('findPull', () => {
  test('finds the open pull request from the head branch, so a retry after a crash opens no second one', async () => {
    const { context, sent } = contextWith([await fixture('forge/pulls/listed')]);
    expect(await findPull(context, 'octo/example', 'edgar/run-1', signal)).toEqual({
      ok: true,
      value: draft,
    });
    const url = new URL(sent[0]?.url ?? '');
    expect(url.pathname).toBe('/repos/octo/example/pulls');
    expect([url.searchParams.get('head'), url.searchParams.get('state')]).toEqual([
      'octo:edgar/run-1',
      'open',
    ]);
  });

  test('reads no open pull request as none', async () => {
    const { context } = contextWith([answer(200, [])]);
    expect(await findPull(context, 'octo/example', 'edgar/run-1', signal)).toEqual({
      ok: true,
      value: undefined,
    });
  });
});

describe('open', () => {
  const request = {
    repository: 'octo/example',
    head: 'edgar/run-1',
    base: 'main',
    title: 'Fix the greeting',
    body: 'Edgar opened this draft.',
  } as const;

  test('opens a pull request ready for review, never a draft', async () => {
    const { context, sent } = contextWith([await fixture('forge/pulls/draft')]);
    expect(await open(context, request, signal)).toEqual({ ok: true, value: draft });
    expect(sent[0]).toMatchObject({
      init: { method: 'POST' },
      body: {
        title: 'Fix the greeting',
        head: 'edgar/run-1',
        base: 'main',
        body: 'Edgar opened this draft.',
        draft: false,
      },
    });
  });

  test('maps a pull request that already exists to a permanent conflict', async () => {
    const { context } = contextWith([await fixture('forge/pulls/duplicate')]);
    expect(await open(context, request, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_conflict', retry: 'permanent', vendorCode: 'custom' },
    });
  });
});

describe('label', () => {
  const labels = ['agent-authored', 'needs-review'];

  test('adds the labels to the pull request as an issue', async () => {
    const added = labels.map((name, index) => ({ id: index + 1, name, color: 'ededed' }));
    const { context, sent } = contextWith([answer(200, added)]);
    expect(await label(context, 'octo/example', 42, labels, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(sent[0]).toMatchObject({ init: { method: 'POST' }, body: { labels } });
    expect(new URL(sent[0]?.url ?? '').pathname).toBe('/repos/octo/example/issues/42/labels');
  });

  test('maps a token that may not write issues to a permanent denial', async () => {
    const refused = {
      message: 'Resource not accessible by integration',
      documentation_url: 'https://docs.github.com/rest/issues/labels#add-labels-to-an-issue',
      status: '403',
    };
    const { context } = contextWith([answer(403, refused)]);
    expect(await label(context, 'octo/example', 42, labels, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_denied', retry: 'permanent', progress: 'refused' },
    });
  });

  test('refuses a pull number that is not positive without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await label(context, 'octo/example', 0, labels, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toHaveLength(0);
  });
});

describe('ready', () => {
  test('marks a draft ready by its node id', async () => {
    const { context, sent } = contextWith([
      await fixture('forge/pulls/draft'),
      await fixture('forge/pulls/ready'),
    ]);
    expect(await ready(context, 'octo/example', 42, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(sent[1]?.body).toMatchObject({
      variables: { input: { pullRequestId: 'PR_kwDOAAAAAA42' } },
    });
  });

  test('takes a pull request already ready as success, with no mutation', async () => {
    const { context, sent } = contextWith([await fixture('forge/pulls/open')]);
    expect(await ready(context, 'octo/example', 43, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(sent).toHaveLength(1);
  });
});

describe('toDraft', () => {
  test('turns a pull request ready for review back into a draft by its node id', async () => {
    const { context, sent } = contextWith([
      await fixture('forge/pulls/open'),
      await fixture('forge/pulls/drafted'),
    ]);
    expect(await toDraft(context, 'octo/example', 43, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(sent[1]?.body).toMatchObject({
      variables: { input: { pullRequestId: 'PR_kwDOAAAAAA43' } },
    });
  });

  test('takes a pull request already a draft as success, with no mutation', async () => {
    const { context, sent } = contextWith([await fixture('forge/pulls/draft')]);
    expect(await toDraft(context, 'octo/example', 42, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(sent).toHaveLength(1);
  });
});

describe('ready and toDraft on a pull request merged or closed', () => {
  test.each(['closed', 'merged'])(
    'toDraft takes a %s pull request as success, with no mutation',
    async (name) => {
      const { context, sent } = contextWith([await fixture(`forge/pulls/${name}`)]);
      expect(await toDraft(context, 'octo/example', 44, signal)).toEqual({
        ok: true,
        value: undefined,
      });
      expect(sent).toHaveLength(1);
    },
  );

  test('ready takes a closed draft as success, with no mutation', async () => {
    const found = await captured('forge/pulls/closed');
    const body = { ...z.record(z.string(), z.unknown()).parse(found.body), draft: true };
    const { context, sent } = contextWith([answer(200, body)]);
    expect(await ready(context, 'octo/example', 44, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(sent).toHaveLength(1);
  });

  test.each([
    ['ready', ready, 'forge/pulls/draft'],
    ['toDraft', toDraft, 'forge/pulls/open'],
  ] as const)(
    '%s takes a mutation GitHub refuses because the pull request was merged meanwhile as success',
    async (_name, mark, before) => {
      const { context, sent } = contextWith([
        await fixture(before),
        await fixture('errors/invalid'),
        await fixture('forge/pulls/merged'),
      ]);
      expect(await mark(context, 'octo/example', 43, signal)).toEqual({
        ok: true,
        value: undefined,
      });
      expect(sent).toHaveLength(3);
    },
  );

  test('passes a refused toDraft through when the pull request is still open', async () => {
    const { context } = contextWith([
      await fixture('forge/pulls/open'),
      await fixture('errors/invalid'),
      await fixture('forge/pulls/open'),
    ]);
    expect(await toDraft(context, 'octo/example', 43, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_invalid' },
    });
  });
});

describe('close', () => {
  test('closes an open pull request without merging it', async () => {
    const { context, sent } = contextWith([
      await fixture('forge/pulls/open'),
      await fixture('forge/pulls/closed'),
    ]);
    expect(await close(context, 'octo/example', 43, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(sent[1]?.init.method).toBe('PATCH');
    expect(new URL(sent[1]?.url ?? '').pathname).toBe('/repos/octo/example/pulls/43');
    expect(sent[1]?.body).toEqual({ state: 'closed' });
  });

  test.each(['closed', 'merged'])(
    'takes a %s pull request as success, with no write',
    async (name) => {
      const { context, sent } = contextWith([await fixture(`forge/pulls/${name}`)]);
      expect(await close(context, 'octo/example', 44, signal)).toEqual({
        ok: true,
        value: undefined,
      });
      expect(sent).toHaveLength(1);
    },
  );

  test('takes a close GitHub refuses because the pull request was merged meanwhile as success', async () => {
    const { context, sent } = contextWith([
      await fixture('forge/pulls/open'),
      await fixture('errors/invalid'),
      await fixture('forge/pulls/merged'),
    ]);
    expect(await close(context, 'octo/example', 43, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(sent).toHaveLength(3);
  });

  test('passes a refused close through when the pull request is still open', async () => {
    const { context } = contextWith([
      await fixture('forge/pulls/open'),
      await fixture('errors/invalid'),
      await fixture('forge/pulls/open'),
    ]);
    expect(await close(context, 'octo/example', 43, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_invalid' },
    });
  });

  test("passes GitHub's refusal of the close through", async () => {
    const { context } = contextWith([
      await fixture('forge/pulls/open'),
      await fixture('errors/unauthenticated'),
    ]);
    expect(await close(context, 'octo/example', 43, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_unauthenticated' },
    });
  });
});

describe('editBody', () => {
  const edit = {
    repository: 'octo/example',
    pull: 43,
    body: 'The CI passed.',
    operationId: '0123456789abcdef0123456789abcdef',
  } as const;
  const stamp = '<!-- edgar:op=0123456789abcdef0123456789abcdef -->';

  test('sends the body with the operation marker at its end', async () => {
    const { context, sent } = contextWith([
      await fixture('forge/pulls/open'),
      await fixture('forge/pulls/open'),
    ]);
    expect(await editBody(context, edit, signal)).toEqual({ ok: true, value: undefined });
    expect(new URL(sent[1]?.url ?? '').pathname).toBe('/repos/octo/example/pulls/43');
    expect(sent[1]).toMatchObject({
      init: { method: 'PATCH' },
      body: { body: `The CI passed.\n\n${stamp}` },
    });
  });

  test('takes a body that already carries the marker as written, with no second edit', async () => {
    const open = await captured('forge/pulls/open');
    const payload = z.looseObject({}).parse(open.body);
    const marked = answer(open.status, { ...payload, body: `Edited by a person.\n\n${stamp}` });
    const { context, sent } = contextWith([marked]);
    expect(await editBody(context, edit, signal)).toEqual({ ok: true, value: undefined });
    expect(sent).toHaveLength(1);
  });

  test('refuses a pull number that is not positive without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await editBody(context, { ...edit, pull: 0 }, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toHaveLength(0);
  });
});
