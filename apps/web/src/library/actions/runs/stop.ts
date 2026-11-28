'use server';

import type { ConfirmationOutcome } from '@edgar/ui/surfaces';
import { revalidatePath } from 'next/cache';
import { requestClient } from '#web/library/api/client';
import { confirmationOf } from '#web/library/rules/outcome';

/**
 * Stops a run, bound to the version that was shown, then refreshes every page that shows it.
 * @param runId The run.
 * @param expectedVersion The version shown, so a second click is refused as stale.
 * @param reason Why, when given.
 * @returns Confirmed, or the server's sentence for a refusal.
 */
export async function stopRun(
  runId: string,
  expectedVersion: number,
  reason: string,
): Promise<ConfirmationOutcome> {
  const client = await requestClient();
  const outcome = await client.call('runsCancel', {
    runId,
    expectedVersion,
    reason: reason.trim() === '' ? undefined : reason.trim(),
  });
  if (outcome.ok) revalidatePath('/', 'layout');
  return confirmationOf(outcome);
}
