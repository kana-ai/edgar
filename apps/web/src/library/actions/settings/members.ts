'use server';

import type { Outcome, OutputOf } from '@edgar/contracts';
import { requestClient } from '#web/library/api/client';
import type { ListPage } from '#web/library/services/settings';

/**
 * Reads the page of members after a cursor, for Load more on Members.
 * @param cursor The cursor the page before gave.
 * @returns The members of the page and the cursor of the next one, or the server's refusal.
 */
export async function loadMembers(
  cursor: string,
): Promise<Outcome<ListPage<OutputOf<'members'>['members'][number]>>> {
  const client = await requestClient();
  const page = await client.call('members', { cursor, limit: 20 });
  return page.ok
    ? { ok: true, value: { rows: page.value.members, nextCursor: page.value.nextCursor } }
    : page;
}
