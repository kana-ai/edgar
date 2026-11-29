'use server';

import type { Outcome, OutputOf } from '@edgar/contracts';
import { revalidatePath } from 'next/cache';
import { requestClient } from '#web/library/api/client';

/**
 * Pauses new work with the Admin's reason, then refreshes Settings.
 * @param reason Why, in their words.
 * @returns Whether new work is paused now, or the server's refusal.
 */
export async function pauseNewWork(reason: string): Promise<Outcome<OutputOf<'pauseStart'>>> {
  const client = await requestClient();
  const outcome = await client.call('pauseStart', { reason });
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}

/**
 * Resumes new work, then refreshes Settings.
 * @returns Whether new work is paused now, or the server's refusal.
 */
export async function resumeNewWork(): Promise<Outcome<OutputOf<'pauseEnd'>>> {
  const client = await requestClient();
  const outcome = await client.call('pauseEnd', {});
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}
