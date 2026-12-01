import { operationId, type Problem, type Slot } from '@edgar/core';
import { Jump, type CardStage, type LocalContext } from '@edgar/engine';
import { z } from 'zod';
import type { CardPorts } from '../shared/ports';
import type { Halt, RunInput } from '../shared/state';

/**
 * The cards a run answers for: its own, then each other finding its batch carries, with the suffix that keeps each card's writes apart; its own card has none, so a run stored before batches owes the same writes.
 * @param input The run input.
 * @returns Each card's id and suffix.
 */
export function cardsOf(
  input: RunInput,
): readonly { readonly target: RunInput['item']['upstreamId']; readonly suffix: string }[] {
  return [
    { target: input.item.upstreamId, suffix: '' },
    ...input.riders.map((rider) => ({ target: rider.upstreamId, suffix: `:${rider.upstreamId}` })),
  ];
}

/**
 * Names the card comment a run owes for an event: one per run, as a question's is, so a later run on the same card writes comments of its own and never takes over an earlier run's.
 * @param event The event, such as `opened`.
 * @param run The run.
 * @returns The comment's slot.
 */
export function commentSlot(event: string, run: string): Slot {
  return `comment:${event}:${run}`;
}

/**
 * Owes one comment for an event on the card and on each other card its batch carries; the event names the slot and the write's operation, so a replay posts it once.
 * @param ports The ports.
 * @param context The step's context, whose transaction the write joins.
 * @param state Any state with the run input.
 * @param event The event, such as opened or declined.
 * @param text What the comment says.
 * @param to With `source`, the comment goes on the item the run came from, on its feed's own mount, such as a pull request under review, in place of the tracker the run's feed names.
 * @returns Nothing.
 */
export async function comment(
  ports: CardPorts,
  context: LocalContext,
  state: { readonly input: RunInput },
  event: string,
  text: string,
  to?: 'source',
): Promise<void> {
  for (const card of cardsOf(state.input)) {
    const write = {
      operationId: operationId(`${context.runId}:comment:${event}${card.suffix}`, 0),
      target: card.target,
      slot: commentSlot(event, context.runId),
      desired: text,
      queuedAt: ports.now(),
    };
    await ports.owe(context, write, to);
  }
}

/**
 * Owes the move of a team run's card, and of each other card its batch carries, to a stage, on its feed's own mount, where the feed's `statuses` name the state; a feed that names none moves nothing, and an outside author's card, whose run never changes code, is never moved.
 * shortcut: nothing moves a card to done yet; a deploy watch, not yet built, will call this with done.
 * @param ports The ports.
 * @param context The step's context, whose transaction the write joins.
 * @param state Any state with the run input.
 * @param stage The stage the card moves to.
 * @returns Nothing.
 */
export async function moved(
  ports: Pick<CardPorts, 'owe' | 'now'>,
  context: LocalContext,
  state: { readonly input: RunInput },
  stage: CardStage,
): Promise<void> {
  if (state.input.trust !== 'team') return;
  for (const card of cardsOf(state.input)) {
    const write = {
      operationId: operationId(`${context.runId}:status:${stage}${card.suffix}`, 0),
      target: card.target,
      slot: 'status',
      desired: stage,
      queuedAt: ports.now(),
    } as const;
    await ports.owe(context, write, 'source');
  }
}

/**
 * Owes the comment that says why the run ends, under the `ended` slot the engine's own ending uses, so the card is told once; then hands the problem to the last step, which stops the run with it; a failing step would roll the comment back.
 * @param ports The ports.
 * @param context The step's context.
 * @param state Any state with the run input.
 * @param text What the comment says.
 * @param found The problem the run ends with.
 * @param to `source` to say it where the run's item came from, such as the pull request a review is on, instead of on the card.
 * @returns The jump to the last step.
 */
export async function halted(
  ports: CardPorts,
  context: LocalContext,
  state: { readonly input: RunInput },
  text: string,
  found: Problem,
  to?: 'source',
): Promise<Jump<'ended', z.infer<typeof Halt>>> {
  await comment(ports, context, state, 'ended', text, to);
  return new Jump('ended', { halt: found });
}
