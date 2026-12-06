import type { PullRequest } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { wordOf } from '../../src/feeds/pulls';

const open: PullRequest = {
  number: 7,
  url: 'https://example.com/acme/web/pull/7',
  head: 'edgar/run-1',
  headSha: 'a'.repeat(40),
  draft: false,
  state: 'open',
};

describe('wordOf', () => {
  test('waits on an open pull request that merges, whose mergeable state is unknown, or whose forge does not say: null is never a conflict', () => {
    expect([
      wordOf({ ...open, mergeable: 'mergeable' }, false),
      wordOf({ ...open, mergeable: 'unknown' }, false),
      wordOf(open, false),
    ]).toEqual([undefined, undefined, undefined]);
  });

  test('wakes the merge wait on a conflict, once per head', () => {
    const first = wordOf({ ...open, mergeable: 'conflicting' });
    const moved = wordOf({ ...open, headSha: 'b'.repeat(40), mergeable: 'conflicting' });
    expect(first).toEqual({
      dedupeKey: `7:conflicting:${'a'.repeat(40)}`,
      payload: { number: 7, state: 'conflicting', url: open.url, head: 'a'.repeat(40) },
    });
    expect(moved?.dedupeKey).toBe(`7:conflicting:${'b'.repeat(40)}`);
  });

  test('wakes the merge wait once when a person marks ready a pull request nobody was told of yet', () => {
    expect(wordOf(open, true)).toEqual({
      dedupeKey: '7:ready',
      payload: { number: 7, state: 'ready', url: open.url, head: 'a'.repeat(40) },
    });
  });

  test('wakes the merge wait once when a watch from before this was kept sees a ready pull request, so its run decides', () => {
    expect(wordOf(open, undefined)?.dedupeKey).toBe('7:ready');
    expect(wordOf({ ...open, draft: true }, undefined)).toBeUndefined();
  });

  test('keeps waiting on a draft nobody was told of, and on a ready pull request already announced', () => {
    expect([wordOf({ ...open, draft: true }, true), wordOf(open, false)]).toEqual([
      undefined,
      undefined,
    ]);
  });

  test('a conflict wins over a person marking ready, so the catch-up decides first', () => {
    expect(wordOf({ ...open, mergeable: 'conflicting' }, true)?.dedupeKey).toBe(
      `7:conflicting:${'a'.repeat(40)}`,
    );
  });

  test('ends the wait on a merge, with the merge commit, or on a close, whatever the mergeable state', () => {
    const mergeCommit = 'c'.repeat(40);
    expect(wordOf({ ...open, state: 'merged', mergeCommit, mergeable: 'conflicting' })).toEqual({
      dedupeKey: '7:merged',
      payload: { number: 7, state: 'merged', url: open.url, mergeCommit },
    });
    expect(wordOf({ ...open, state: 'closed' })).toEqual({
      dedupeKey: '7:closed',
      payload: { number: 7, state: 'closed', url: open.url },
    });
  });
});
