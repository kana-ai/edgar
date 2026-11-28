'use server';

import { revalidatePath } from 'next/cache';
import { requestClient } from '#web/library/api/client';
import { sentenceOf } from '#web/library/rules/outcome';

/**
 * Starts a new run that retries this one, from a stage or from the start, then refreshes every page that lists runs.
 * @param runId The run to retry.
 * @param expectedVersion The version shown, so a second click is refused as stale.
 * @param fromStage The stage to start from; the start when undefined.
 * @returns The new run's id, or the server's sentence for a refusal.
 */
export async function retryRun(
  runId: string,
  expectedVersion: number,
  fromStage: number | undefined,
): Promise<
  { readonly ok: true; readonly runId: string } | { readonly ok: false; readonly message: string }
> {
  const client = await requestClient();
  const outcome = await client.call('runsRetry', { runId, expectedVersion, fromStage });
  if (!outcome.ok) return { ok: false, message: sentenceOf(outcome.error) };
  revalidatePath('/', 'layout');
  return { ok: true, runId: outcome.value.runId };
}
