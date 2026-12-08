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

/** The time a pass reads the pull request at. */
const now = new Date('2026-01-10T00:00:00Z');

/** A watch whose run already asked about its draft, or owes it no question. */
const asked = { asked: true } as const;

describe('wordOf', () => {
  test('waits on an open pull request that merges, whose mergeable state is unknown, or whose forge does not say: null is never a conflict', () => {
    const told = { ...asked, announce: false };
    expect([
      wordOf({ ...open, mergeable: 'mergeable' }, told, now),
      wordOf({ ...open, mergeable: 'unknown' }, told, now),
      wordOf(open, told, now),
    ]).toEqual([undefined, undefined, undefined]);
  });

  test('wakes the merge wait on a conflict, once per head', () => {
    const first = wordOf({ ...open, mergeable: 'conflicting' }, asked, now);
    const moved = wordOf(
      { ...open, headSha: 'b'.repeat(40), mergeable: 'conflicting' },
      asked,
      now,
    );
    expect(first).toEqual({
      dedupeKey: `7:conflicting:${'a'.repeat(40)}`,
      payload: { number: 7, state: 'conflicting', url: open.url, head: 'a'.repeat(40) },
    });
    expect(moved?.dedupeKey).toBe(`7:conflicting:${'b'.repeat(40)}`);
  });

  test('wakes the merge wait once when a person marks ready a pull request nobody was told of yet', () => {
    expect(wordOf(open, { ...asked, announce: true }, now)).toEqual({
      dedupeKey: '7:ready',
      payload: { number: 7, state: 'ready', url: open.url, head: 'a'.repeat(40) },
    });
  });

  test('wakes the merge wait once when a watch from before this was kept sees a ready pull request, so its run decides', () => {
    expect(wordOf(open, asked, now)?.dedupeKey).toBe('7:ready');
    expect(wordOf({ ...open, draft: true }, asked, now)).toBeUndefined();
  });

  test('keeps waiting on a draft its run already asked about, and on a ready pull request already announced', () => {
    expect([
      wordOf({ ...open, draft: true }, { ...asked, announce: true }, now),
      wordOf(open, { ...asked, announce: false }, now),
    ]).toEqual([undefined, undefined]);
  });

  test('wakes a watch from before held drafts asked once per head of its draft, so its run decides whether it owes a question', () => {
    const draft = { ...open, draft: true };
    expect(wordOf(draft, { announce: true }, now)).toEqual({
      dedupeKey: `7:draft:${'a'.repeat(40)}`,
      payload: { number: 7, state: 'draft', url: open.url, head: 'a'.repeat(40) },
    });
    expect(wordOf({ ...draft, headSha: 'b'.repeat(40) }, {}, now)?.dedupeKey).toBe(
      `7:draft:${'b'.repeat(40)}`,
    );
  });

  test('wakes a held draft once its reminder is due, once, saying whether it is still a draft', () => {
    const remindAt = '2026-01-09T00:00:00.000Z';
    expect(wordOf({ ...open, draft: true }, { ...asked, remindAt }, now)).toEqual({
      dedupeKey: `7:remind:${remindAt}`,
      payload: { number: 7, state: 'remind', url: open.url, head: 'a'.repeat(40), draft: true },
    });
    const later = { ...asked, remindAt: '2026-01-11T00:00:00.000Z' };
    expect(wordOf({ ...open, draft: true }, later, now)).toBeUndefined();
    expect(wordOf(open, { ...asked, announce: false, remindAt }, now)?.payload).toMatchObject({
      state: 'remind',
      draft: false,
    });
  });

  test('wakes a held draft at once, before its reminder is due, once it is no longer a draft, so its run goes back to the merge wait', () => {
    const remindAt = '2026-01-11T00:00:00.000Z';
    expect(wordOf(open, { ...asked, announce: false, remindAt }, now)).toEqual({
      dedupeKey: `7:remind:${remindAt}`,
      payload: { number: 7, state: 'remind', url: open.url, head: 'a'.repeat(40), draft: false },
    });
  });

  test('a conflict wins over a person marking ready, so the catch-up decides first', () => {
    expect(
      wordOf({ ...open, mergeable: 'conflicting' }, { ...asked, announce: true }, now)?.dedupeKey,
    ).toBe(`7:conflicting:${'a'.repeat(40)}`);
  });

  test('ends the wait on a merge, with the merge commit, or on a close, whatever the mergeable state', () => {
    const mergeCommit = 'c'.repeat(40);
    expect(
      wordOf({ ...open, state: 'merged', mergeCommit, mergeable: 'conflicting' }, asked, now),
    ).toEqual({
      dedupeKey: '7:merged',
      payload: { number: 7, state: 'merged', url: open.url, mergeCommit },
    });
    expect(wordOf({ ...open, state: 'closed' }, asked, now)).toEqual({
      dedupeKey: '7:closed',
      payload: { number: 7, state: 'closed', url: open.url },
    });
  });
});
