'use server';

import type { MemoryDraft } from '@edgar/ui/screens';
import type { ConfirmationOutcome } from '@edgar/ui/surfaces';
import { requestClient } from '#web/library/api/client';
import { captureMemory } from '#web/library/services/agents';

/**
 * Proposes a memory for a project as the signed-in person; it waits until an operator accepts it.
 * @param draft The project and the content.
 * @returns Confirmed, or the server's sentence for the dialog to show.
 */
export async function proposeMemory(draft: MemoryDraft): Promise<ConfirmationOutcome> {
  return captureMemory(await requestClient(), draft);
}
