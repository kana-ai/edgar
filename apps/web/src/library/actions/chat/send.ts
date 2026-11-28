'use server';

import { revalidatePath } from 'next/cache';
import { requestClient } from '#web/library/api/client';
import { sentenceOf } from '#web/library/rules/outcome';

/**
 * Asks Edgar in Chat as the signed-in person: one card.answer run starts per message id, so a repeat is kept once; typing @edgar is the same send. Then Chat is drawn again.
 * @param message The id the browser picked, the text, and the run it is about, if any.
 * @returns The thread it went to, or the server's sentence for a refusal.
 */
export async function sendMessage(message: {
  readonly messageId: string;
  readonly text: string;
  readonly runId: string | undefined;
}): Promise<
  | { readonly ok: true; readonly threadId: string }
  | { readonly ok: false; readonly message: string }
> {
  const client = await requestClient();
  const outcome = await client.call('chatSend', message);
  if (!outcome.ok) return { ok: false, message: sentenceOf(outcome.error) };
  revalidatePath('/chat');
  return { ok: true, threadId: outcome.value.threadId };
}
