import type { Outcome } from '@edgar/contracts';
import { describe, expect, test } from 'bun:test';
import { everyPage } from '#web/library/api/pages';

type Tail = { readonly nextCursor: string | null };

describe('everyPage', () => {
  test('reads each page after the one before, until the last', async () => {
    const asked: (string | undefined)[] = [];
    const pages = await everyPage(async (cursor) => {
      asked.push(cursor);
      const next = cursor === undefined ? 'a' : cursor === 'a' ? 'b' : null;
      return { ok: true, value: { rows: [cursor ?? 'first'], nextCursor: next } };
    });
    expect([asked, pages]).toEqual([
      [undefined, 'a', 'b'],
      {
        ok: true,
        value: [
          { rows: ['first'], nextCursor: 'a' },
          { rows: ['a'], nextCursor: 'b' },
          { rows: ['b'], nextCursor: null },
        ],
      },
    ]);
  });

  test('passes on a refusal from a later page', async () => {
    const pages = await everyPage(async (cursor): Promise<Outcome<Tail>> =>
      cursor === undefined
        ? { ok: true, value: { nextCursor: 'a' } }
        : { ok: false, error: { code: 'not_permitted', message: 'No.', fix: 'Ask an admin.' } },
    );
    expect(pages).toMatchObject({ ok: false, error: { code: 'not_permitted' } });
  });

  test('throws when a route sends the same cursor twice, instead of reading forever', async () => {
    const pages = everyPage(async (): Promise<Outcome<Tail>> => ({
      ok: true,
      value: { nextCursor: 'a' },
    }));
    const settled = await pages.then(
      () => 'read',
      () => 'threw',
    );
    expect(settled).toBe('threw');
  });
});
