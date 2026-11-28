'use server';

import type { Answer } from '@edgar/ui/screens';
import { revalidatePath } from 'next/cache';
import { requestClient } from '#web/library/api/client';
import { answerInput } from '#web/library/rules/decide';
import { resultOf, type CardOutcome } from '#web/library/rules/outcome';

/**
 * Answers a run's question as the signed-in person, then refreshes every page that shows it.
 * @param questionId The question.
 * @param answer The option picked, with the instruction beside it, or the instruction alone.
 * @returns Ok, or the server's sentence for a refusal.
 */
export async function answerQuestion(questionId: string, answer: Answer): Promise<CardOutcome> {
  const client = await requestClient();
  const outcome = await client.call('questionsAnswer', answerInput(questionId, answer));
  if (outcome.ok) revalidatePath('/', 'layout');
  return resultOf(outcome);
}
