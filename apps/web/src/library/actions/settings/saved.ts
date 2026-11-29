'use server';

import type { Outcome } from '@edgar/contracts';
import { requestClient } from '#web/library/api/client';
import { savedOf, type SavedSettings } from '#web/library/services/settings';

/**
 * Reads edgar.toml as the server has it now, after a save was refused because someone changed it first.
 * @returns The text and its hash, or the server's refusal.
 */
export async function readSaved(): Promise<Outcome<SavedSettings>> {
  return savedOf(await requestClient());
}
