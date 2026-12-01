'use server';

import type { Outcome } from '@edgar/contracts';
import type { FeederData } from '@edgar/ui/screens';
import { requestClient, requestZone } from '#web/library/api/client';
import { feederPage, itemsOf } from '#web/library/services/feeder';

/** The next page of a feeder's items as the screen shows them, where the page after starts, and how many items there are in all. */
export type FeederItemsPage = Pick<FeederData, 'items' | 'details'> & {
  readonly cursor: string | null;
  readonly count: number;
};

/**
 * Reads the next page of what a feeder mount brought in to one project, in the reader's zone.
 * @param mount The mount id.
 * @param project The project's slug.
 * @param cursor Where the page starts.
 * @returns The page, or the server's refusal.
 */
export async function loadFeederItems(
  mount: string,
  project: string,
  cursor: string,
): Promise<Outcome<FeederItemsPage>> {
  const [client, zone] = await Promise.all([requestClient(), requestZone()]);
  const page = await client.call('feederItems', {
    mountId: mount,
    project,
    cursor,
    limit: feederPage,
  });
  if (!page.ok) return page;
  return {
    ok: true,
    value: {
      ...itemsOf(page.value.items, new Date(), zone),
      cursor: page.value.nextCursor,
      count: page.value.count,
    },
  };
}
