'use server';

import type { Outcome, OutputOf } from '@edgar/contracts';
import { requestClient } from '#web/library/api/client';
import type { ListPage } from '#web/library/services/settings';

/**
 * Runs the doctor and reads the page of its checks after a cursor, for Load more on General.
 * @param cursor The cursor the page before gave.
 * @returns The checks of the page and the cursor of the next one, or the server's refusal.
 */
export async function loadChecks(
  cursor: string,
): Promise<Outcome<ListPage<OutputOf<'doctor'>['checks'][number]>>> {
  const client = await requestClient();
  const page = await client.call('doctor', { cursor, limit: 20 });
  return page.ok
    ? { ok: true, value: { rows: page.value.checks, nextCursor: page.value.nextCursor } }
    : page;
}
