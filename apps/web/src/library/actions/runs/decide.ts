'use server';

import { revalidatePath } from 'next/cache';
import { requestClient } from '#web/library/api/client';
import { resultOf, type CardOutcome } from '#web/library/rules/outcome';

/**
 * Approves or denies a side effect, bound to the version that was shown, then refreshes every page that shows it.
 * @param approvalId The approval.
 * @param expectedVersion The version shown, so a second click is refused as stale.
 * @param decision Approve or deny.
 * @param reason Why, for a denial.
 * @returns Ok, or the server's sentence for a refusal.
 */
export async function decideApproval(
  approvalId: string,
  expectedVersion: number,
  decision: 'approve' | 'deny',
  reason: string,
): Promise<CardOutcome> {
  const client = await requestClient();
  const outcome = await client.call('approvalsDecide', {
    approvalId,
    expectedVersion,
    decision,
    reason: reason.trim() === '' ? undefined : reason.trim(),
  });
  if (outcome.ok) revalidatePath('/', 'layout');
  return resultOf(outcome);
}
