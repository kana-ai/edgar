import { ok, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import type { z } from 'zod';
import { movedText, sentence } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import type { Moved, Seen } from '../shared/state';
import { comment } from './tracker';

/** What became of a move triage decided on: the jump that ends the run, or why this run works the card instead. */
type MoveOutcome = Jump<'ended', z.infer<typeof Moved>> | string;

/**
 * Moves a finding to the project triage named, once: the other project's run starts in this step's own transaction, the card hears where it went, and this run ends done. A project the finding cannot go to, and a finding that was moved before, are worked here instead, so no person is asked and no finding goes round.
 * @param ports The ports.
 * @param context The step's context, whose transaction the run and the comment join.
 * @param seen The seen state, with the projects the finding can go to.
 * @param reason Triage's reason.
 * @param project The project triage named, if any.
 * @returns The jump that ends the run, the reason to work the card here, or the failure.
 */
export async function handedOver(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  reason: string,
  project: string | undefined,
): Promise<Result<MoveOutcome, CallFailure>> {
  const why = (text: string) => ok(`${sentence(reason)} ${text} So the card is worked here.`);
  const from = seen.input.moved;
  if (from !== undefined) return why(`Edgar moved it here from ${from.repository} before.`);
  if (project === undefined || !seen.movable.includes(project))
    return why('It cannot be moved to the project triage named.');
  const input = {
    ...seen.input,
    moved: { of: context.runId, repository: seen.project.repository, reason },
  };
  const started = await ports.move(context, { project, input });
  if (!started.ok) return started;
  if (!started.value) return why(`${project} already ran it or no longer reads it.`);
  await comment(ports, context, seen, 'ended', movedText(project, reason));
  return ok(new Jump('ended', { moved: { project } }));
}
