'use server';

import type { Outcome, OutputOf } from '@edgar/contracts';
import { revalidatePath } from 'next/cache';
import { requestClient } from '#web/library/api/client';

/**
 * Sets the name EDGAR shows for you, then refreshes Settings.
 * @param name The name, as typed.
 * @returns Your account with the new name, or the server's refusal.
 */
export async function nameAccount(name: string): Promise<Outcome<OutputOf<'accountName'>>> {
  const client = await requestClient();
  const outcome = await client.call('accountName', { name });
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}

/**
 * Takes you out of the workspace and retires your model keys, then refreshes Settings.
 * @returns How many keys were retired, or the server's refusal, such as for the last Admin.
 */
export async function leaveWorkspace(): Promise<Outcome<OutputOf<'accountLeave'>>> {
  const client = await requestClient();
  const outcome = await client.call('accountLeave', {});
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}
