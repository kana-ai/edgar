import { ok, type CallFailure, type Result } from '@edgar/core';
import type { DeployHeard, DeployWatch, LocalContext } from '@edgar/engine';
import type { z } from 'zod';
import { liveText, overdueText } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { comment, moved } from './tracker';
import { carried } from '../shared/reply';
import { Drafted, PullClosed } from '../shared/state';

const dayMilliseconds = 86_400_000;

/**
 * What the deploy wait watches after a merge, or nothing when the project names no releases or the forge named no merge commit.
 * @param ports The ports, for the time.
 * @param state The drafted state.
 * @param closed The forge's word on the merged pull request.
 * @returns The watch, or undefined.
 */
export function deployWatchOf(
  ports: Pick<CardPorts, 'now'>,
  state: z.infer<typeof Drafted>,
  closed: z.infer<typeof PullClosed>,
): z.infer<typeof DeployWatch> | undefined {
  const releases = state.project.releases;
  if (releases === undefined || closed.mergeCommit === undefined) return undefined;
  const deadline = new Date(ports.now().getTime() + releases.waitDays * dayMilliseconds);
  return {
    releases: releases.mount,
    service: releases.service,
    environment: releases.environment,
    forge: state.project.mount,
    repository: state.project.repository,
    commit: closed.mergeCommit,
    deadline: deadline.toISOString(),
  };
}

/**
 * Tells the card what the deploy wait heard: the fix runs on every fleet, which moves the card to done, or it still does not after the wait, which asks the team to check and leaves the card in testing; either way the merged pull request goes on to the last step, so the run succeeds.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param heard What the deploy wait heard.
 * @returns The merged pull request, or the failure.
 */
export async function deployed(
  ports: CardPorts,
  context: LocalContext,
  heard: z.infer<typeof DeployHeard>,
): Promise<Result<z.infer<typeof PullClosed>, CallFailure>> {
  const state = await carried(ports, context, 'watch', Drafted);
  if (!state.ok) return state;
  const closed = await carried(ports, context, 'merged', PullClosed);
  if (!closed.ok) return closed;
  const days = state.value.project.releases?.waitDays ?? 0;
  const text =
    heard.outcome === 'live'
      ? liveText(heard.environment, heard.fleets)
      : overdueText(heard.environment, days);
  await comment(ports, context, state.value, heard.outcome, text);
  if (heard.outcome === 'live') await moved(ports, context, state.value, 'done');
  return ok(closed.value);
}
