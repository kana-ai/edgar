'use server';

import type { Outcome, OutputOf } from '@edgar/contracts';
import { revalidatePath } from 'next/cache';
import { requestClient } from '#web/library/api/client';

/**
 * Pauses a project's feeders of a mount with the Admin's reason, when they gave one, then refreshes the feeder's page.
 * @param project The project's slug.
 * @param mount The mount id.
 * @param reason Why, in their words; blank gives none.
 * @returns The feeders by name and whether each is polled, or the server's refusal.
 */
export async function pauseFeeder(
  project: string,
  mount: string,
  reason: string,
): Promise<Outcome<OutputOf<'feedsPause'>>> {
  const client = await requestClient();
  const trimmed = reason.trim();
  const outcome = await client.call('feedsPause', {
    projectId: project,
    mountId: mount,
    ...(trimmed === '' ? {} : { reason: trimmed }),
  });
  if (outcome.ok) revalidatePath(`/integrations/feeders/${mount}`);
  return outcome;
}

/**
 * Resumes a project's feeders of a mount, then refreshes the feeder's page.
 * @param project The project's slug.
 * @param mount The mount id.
 * @returns The feeders by name and whether each is polled, or the server's refusal.
 */
export async function resumeFeeder(
  project: string,
  mount: string,
): Promise<Outcome<OutputOf<'feedsResume'>>> {
  const client = await requestClient();
  const outcome = await client.call('feedsResume', { projectId: project, mountId: mount });
  if (outcome.ok) revalidatePath(`/integrations/feeders/${mount}`);
  return outcome;
}
