'use server';

import type { Outcome } from '@edgar/contracts';
import { requestClient } from '#web/library/api/client';
import { readMemory, type MemoryPage } from '#web/library/services/agents';

/**
 * Searches project memory as the signed-in person, for the memory tab and its Load more.
 * @param query The words, trimmed.
 * @param cursor The cursor the page before gave, or undefined for the first page.
 * @returns The page of results, or the server's refusal.
 */
export async function searchMemory(
  query: string,
  cursor: string | undefined,
): Promise<Outcome<MemoryPage>> {
  return readMemory(await requestClient(), query, cursor);
}
