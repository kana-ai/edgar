'use server';

import type { Outcome } from '@edgar/contracts';
import type { MemoryResults } from '@edgar/ui/screens';
import { requestClient } from '#web/library/api/client';
import { readMemory } from '#web/library/services/agents';

/**
 * Searches project memory as the signed-in person, for the memory tab.
 * @param query The words, trimmed.
 * @returns Every result best first, or the server's refusal.
 */
export async function searchMemory(query: string): Promise<Outcome<MemoryResults>> {
  return readMemory(await requestClient(), query);
}
