import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { branch, branchProtected, head, repositoryPrivate } from '../../src/forge/refs';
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

const sha = '6dcb09b5b57875f334f61aebed695e2e4193db5e';

const other = 'aa218f56b14c9653891f9e74264a383fa43fefbd';

describe('head', () => {
  test('reads the commit a branch points at', async () => {
    const { context, sent } = contextWith([await fixture('forge/refs/ref')]);
    expect(await head(context, 'octo/example', 'edgar/run-1', signal)).toEqual({
      ok: true,
      value: sha,
    });
    expect(new URL(sent[0]?.url ?? '').pathname).toBe(
      '/repos/octo/example/git/ref/heads/edgar/run-1',
    );
  });

  test('reads a missing branch as no head', async () => {
    const { context } = contextWith([await fixture('errors/missing')]);
    expect(await head(context, 'octo/example', 'edgar/run-1', signal)).toEqual({
      ok: true,
      value: undefined,
    });
  });

  test('passes any other failure through, without the token', async () => {
    const { context } = contextWith([await fixture('errors/unauthenticated')]);
    const result = await head(context, 'octo/example', 'main', signal);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_unauthenticated' } });
    expect(JSON.stringify(result)).not.toContain(token);
  });

  test('refuses a bad repository name without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await head(context, 'octo/../x', 'main', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid', kind: 'rejected' },
    });
    expect(sent).toHaveLength(0);
  });
});

describe('branch', () => {
  test('creates the ref at the commit', async () => {
    const found = await captured('forge/refs/ref');
    const { context, sent } = contextWith([answer(201, found.body, found.headers)]);
    expect(await branch(context, 'octo/example', 'edgar/run-1', sha, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(sent[0]).toMatchObject({
      init: { method: 'POST' },
      body: { ref: 'refs/heads/edgar/run-1', sha },
    });
    expect(new URL(sent[0]?.url ?? '').pathname).toBe('/repos/octo/example/git/refs');
  });

  test('takes a branch that already exists at the same commit as success', async () => {
    const { context, sent } = contextWith([
      await fixture('forge/refs/exists'),
      await fixture('forge/refs/ref'),
    ]);
    expect(await branch(context, 'octo/example', 'edgar/run-1', sha, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(sent.map((each) => each.init.method)).toEqual(['POST', 'GET']);
  });

  test('takes a branch that already exists at another commit as a conflict', async () => {
    const { context } = contextWith([
      await fixture('forge/refs/exists'),
      await fixture('forge/refs/ref'),
    ]);
    expect(await branch(context, 'octo/example', 'edgar/run-1', other, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_conflict', kind: 'conflict', retry: 'permanent' },
    });
  });

  test('refuses a commit that is not 40 hex digits without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await branch(context, 'octo/example', 'edgar/run-1', 'HEAD', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toHaveLength(0);
  });
});

describe('branchProtected', () => {
  test('reads whether GitHub protects a branch from its captured answer', async () => {
    const found = await captured('forge/refs/branch');
    const body = z.record(z.string(), z.unknown()).parse(found.body);
    const guarded = contextWith([answer(200, { ...body, protected: true })]);
    const open = contextWith([await fixture('forge/refs/branch')]);
    expect(await branchProtected(guarded.context, 'octo/example', 'move-button', signal)).toEqual({
      ok: true,
      value: true,
    });
    expect(await branchProtected(open.context, 'octo/example', 'move-button', signal)).toEqual({
      ok: true,
      value: false,
    });
    expect(new URL(open.sent[0]?.url ?? '').pathname).toBe(
      '/repos/octo/example/branches/move-button',
    );
  });

  test('maps a missing branch to a permanent not found', async () => {
    const { context } = contextWith([await fixture('errors/missing')]);
    expect(await branchProtected(context, 'octo/example', 'gone', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_not_found', retry: 'permanent' },
    });
  });

  test('refuses a bad branch name without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await branchProtected(context, 'octo/example', 'bad..name', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toEqual([]);
  });
});

describe('repositoryPrivate', () => {
  test('reads whether GitHub marks a repository private', async () => {
    const hidden = contextWith([answer(200, { id: 1, private: true })]);
    const open = contextWith([answer(200, { id: 2, private: false })]);
    expect(await repositoryPrivate(hidden.context, 'octo/example', signal)).toEqual({
      ok: true,
      value: true,
    });
    expect(await repositoryPrivate(open.context, 'octo/example', signal)).toEqual({
      ok: true,
      value: false,
    });
    expect(new URL(hidden.sent[0]?.url ?? '').pathname).toBe('/repos/octo/example');
  });

  test('maps a repository the token cannot see to a permanent not found', async () => {
    const { context } = contextWith([await fixture('errors/missing')]);
    expect(await repositoryPrivate(context, 'octo/example', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_not_found', retry: 'permanent' },
    });
  });
});
