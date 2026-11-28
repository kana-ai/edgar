'use server';

import type { Outcome, OutputOf } from '@edgar/contracts';
import { requestClient } from '#web/library/api/client';

/**
 * Checks a proposed edgar.toml the way the server loads it, writing nothing.
 * @param baseSha256 The hash of the file the text was edited from, so an edit of an old file is refused as stale.
 * @param content The whole proposed text.
 * @returns The diff and the problems a parse raises, or the server's refusal.
 */
export async function previewSettings(
  baseSha256: string,
  content: string,
): Promise<Outcome<OutputOf<'settingsPreview'>>> {
  const client = await requestClient();
  return client.call('settingsPreview', { file: 'edgar.toml', baseSha256, content });
}
