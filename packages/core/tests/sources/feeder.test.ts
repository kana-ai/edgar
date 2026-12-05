import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import {
  cardContext,
  commentCharacters,
  commentProse,
  commentLimit,
  feedPosition,
  savedPosition,
  upstreamId,
} from '../../src/sources/feeder';
import { operationId } from '../../src/sources/tracker';

describe('source values', () => {
  it('refuses an empty upstream id', () => {
    expect(upstreamId.safeParse('').success).toBe(false);
    expect(upstreamId.safeParse('owner/repo#12').success).toBe(true);
  });

  it('bounds a feed position at 16 KiB, the bound the database keeps', () => {
    expect([
      feedPosition.safeParse('x'.repeat(16_384)).success,
      feedPosition.safeParse('x'.repeat(16_385)).success,
    ]).toEqual([true, false]);
  });

  it('reads a saved position, and starts fresh from one that is missing, not JSON or refused', () => {
    const Position = z.strictObject({ page: z.int() });
    const fresh = { page: 0 };
    const read = (text: string | null) =>
      savedPosition(Position, text === null ? null : feedPosition.parse(text), fresh);
    expect([read(null), read('not json'), read('{"page":"one"}'), read('{"page":3}')]).toEqual([
      fresh,
      fresh,
      fresh,
      { page: 3 },
    ]);
  });

  it('keeps the newest comments, each clipped by characters, and the links the body does not hold, once each', () => {
    const comments = Array.from({ length: commentLimit + 5 }, (_, index) => `comment ${index}`);
    const long = 'é'.repeat(commentCharacters + 10);
    const context = cardContext(
      'See https://example.com/a for the log.',
      [long, ...comments],
      ['https://example.com/a', 'https://example.com/b', 'https://example.com/b'],
    );
    expect(context.comments).toHaveLength(commentLimit);
    expect(context.comments?.slice(0, 2).map(String)).toEqual([
      'é'.repeat(commentCharacters),
      'comment 0',
    ]);
    expect(context.links).toEqual(['https://example.com/b']);
  });

  it('leaves out the comments and links a card has none of', () => {
    expect(cardContext('https://example.com/a', [], ['https://example.com/a'])).toEqual({});
  });

  it('derives the same operation id for the same row and version, and another for the next version', () => {
    const row = '0b6f2f63-0f50-4a3c-9a43-4f1d27f6d1a1';
    expect(operationId(row, 1)).toBe(operationId(row, 1));
    expect(operationId(row, 1)).not.toBe(operationId(row, 2));
    expect(operationId(row, 1)).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('commentProse', () => {
  it('drops fenced code, code spans and quoted lines, and keeps the words a person wrote', () => {
    const text = [
      '> @jf wrote this earlier',
      'Add `@Injectable()` and ``@types/node``',
      '```ts',
      '@Component({})',
      '```',
      '~~~',
      '@decorator',
      '~~~',
      'Thanks @bill',
    ].join('\n');
    expect(commentProse(text)).toBe('Add  and \nThanks @bill');
  });

  it('reads long runs of backticks in one pass, keeping a run no run of its length closes', () => {
    const run = `x${'`'.repeat(100_000)}`;
    expect(commentProse(run)).toBe(run);
    expect(commentProse('`a'.repeat(50_000))).toBe('a'.repeat(25_000));
    expect(commentProse(`${'``a'.repeat(3)}\`b`)).toBe('a``a`b');
  });

  it('closes a code span only with a run of as many backticks', () => {
    expect(commentProse('keep ``a ` b`` @jf `c`')).toBe('keep  @jf ');
  });

  it('drops the rest of a comment whose code fence never closes', () => {
    expect(commentProse('Look:\n```\n@jf')).toBe('Look:');
  });
});
