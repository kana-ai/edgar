'use server';

import type { Outcome } from '@edgar/contracts';
import { revalidatePath } from 'next/cache';
import { requestClient } from '#web/library/api/client';

/**
 * Calls a route an extension screen's button names, as the signed-in person, then refreshes that extension's screens.
 * @param mountId The mount whose screen holds the button.
 * @param path The route's path, starting with `/`.
 * @param input What the button sends with what the person typed.
 * @returns The route's answer, or the server's refusal.
 */
export async function callScreen(
  mountId: string,
  path: string,
  input: Readonly<Record<string, unknown>>,
): Promise<Outcome<unknown>> {
  const client = await requestClient();
  const outcome = await client.extension('POST', mountId, path, input);
  if (outcome.ok) revalidatePath(`/x/${encodeURIComponent(mountId)}`, 'layout');
  return outcome;
}
