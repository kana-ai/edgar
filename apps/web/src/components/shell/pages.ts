'use client';

import type { Outcome } from '@edgar/contracts';
import { useState, useTransition } from 'react';
import { say } from '#web/components/shell/toasts';
import { sentenceOf } from '#web/library/rules/outcome';
import type { ListPage, PageMark } from '#web/library/services/settings';

/** The rows loaded after the first page, and what they were loaded on top of. */
type Later<Row> = { readonly basis: unknown; readonly page: ListPage<Row> };

/**
 * Holds the pages a list loaded in place after its first one; when the first page is drawn anew, the later ones are dropped.
 * @param basis The first page's data as the server drew it; a new one starts the list over.
 * @param first Where the list stood after its first page.
 * @param load Reads the page after a cursor.
 * @returns The later rows, and Load more's props while there is a next page.
 */
export function usePages<Row>(
  basis: unknown,
  first: PageMark,
  load: (cursor: string) => Promise<Outcome<ListPage<Row>>>,
) {
  const [later, setLater] = useState<Later<Row> | undefined>(undefined);
  const [busy, startTransition] = useTransition();
  const page = later !== undefined && later.basis === basis ? later.page : undefined;
  const rows = page?.rows ?? [];
  const nextCursor = page === undefined ? first.nextCursor : page.nextCursor;
  const onLoad = (cursor: string) => {
    startTransition(async () => {
      const outcome = await load(cursor);
      if (!outcome.ok) {
        say(sentenceOf(outcome.error), true);
        return;
      }
      const next = { rows: [...rows, ...outcome.value.rows], nextCursor: outcome.value.nextCursor };
      setLater({ basis, page: next });
    });
  };
  return {
    rows,
    more:
      nextCursor === null
        ? undefined
        : {
            busy,
            onLoad: () => {
              onLoad(nextCursor);
            },
          },
  };
}
