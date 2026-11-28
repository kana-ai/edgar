'use server';

import type { Outcome, OutputOf } from '@edgar/contracts';
import { requestClient } from '#web/library/api/client';
import type { ListPage } from '#web/library/services/settings';

/**
 * Reads the page of mounted extensions after a cursor, for Load more on Integrations.
 * @param cursor The cursor the page before gave.
 * @returns The extensions of the page and the cursor of the next one, or the server's refusal.
 */
export async function loadExtensions(
  cursor: string,
): Promise<Outcome<ListPage<OutputOf<'extensions'>['mounts'][number]>>> {
  const client = await requestClient();
  const page = await client.call('extensions', { cursor, limit: 20 });
  return page.ok
    ? { ok: true, value: { rows: page.value.mounts, nextCursor: page.value.nextCursor } }
    : page;
}
