'use server';

import type { Outcome } from '@edgar/contracts';
import type { Release } from '@edgar/ui/screens';
import { requestClient } from '#web/library/api/client';
import { zoneOf } from '#web/library/api/configuration';
import { releasePageOf } from '#web/library/services/releases';
import type { ListPage } from '#web/library/services/settings';

/**
 * Reads the page of a project's releases after a cursor, for Load more on Releases.
 * @param project The project shown.
 * @param cursor The cursor the page before gave.
 * @returns The releases of the page and the cursor of the next one, or the server's refusal.
 */
export async function loadReleasePage(
  project: string,
  cursor: string,
): Promise<Outcome<ListPage<Release>>> {
  const client = await requestClient();
  return releasePageOf(client, project, cursor, new Date(), zoneOf(process.env));
}
