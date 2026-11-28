'use server';

import type { Outcome, OutputOf } from '@edgar/contracts';
import { revalidatePath } from 'next/cache';
import { requestClient } from '#web/library/api/client';

/**
 * Writes a new edgar.toml when it parses and was edited from the file on disk, then refreshes Settings.
 * @param baseSha256 The hash of the file the text was edited from, so a second writer is refused as stale.
 * @param content The whole new text.
 * @returns How the write went and the doctor's report after it, or the server's refusal.
 */
export async function applySettings(
  baseSha256: string,
  content: string,
): Promise<Outcome<OutputOf<'settingsChange'>>> {
  const client = await requestClient();
  const outcome = await client.call('settingsChange', { file: 'edgar.toml', baseSha256, content });
  if (outcome.ok) revalidatePath('/settings');
  return outcome;
}
