import { ok, operationId, problem, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '@edgar/agents';
import { declinedText } from '../shared/messages';
import { freeze } from './plan';
import { partPlanned, planReply, startParts } from './parts';
import type { CardPorts } from '../shared/ports';
import { Analysis, type Halt, Planned, Seen, Triaged, type RunInput } from '../shared/state';
import { seenWrite } from '../verdicts/triage';
import { cardsOf, commentSlot, halted } from './tracker';
import { carried, Reply, reread } from '../shared/reply';

/**
 * The first step: owes the "seen" reaction before any model runs, and reads the project and its other open cards Edgar has runs for; a run that is one part of a change another run planned goes straight to its checkout with the plan it was given, since that run saw the card, triaged and planned it.
 * @param ports The ports.
 * @param context The step's context, whose transaction the owed write joins.
 * @param input The run input.
 * @returns The run input, the project and the other cards, or a part's jump to its checkout.
 */
export async function seen(
  ports: CardPorts,
  context: LocalContext,
  input: RunInput,
): Promise<Result<z.infer<typeof Seen> | Jump<'slot', z.infer<typeof Planned>>, CallFailure>> {
  const project = await ports.project(context);
  if (!project.ok) return project;
  if (input.part !== undefined)
    return ok(
      new Jump('slot', partPlanned({ input, project: project.value, others: [] }, input.part)),
    );
  for (const card of cardsOf(input)) {
    const operation =
      card.suffix === ''
        ? operationId(context.runId, 0)
        : operationId(`${context.runId}:seen${card.suffix}`, 0);
    await ports.owe(context, seenWrite(card.target, operation, ports.now()));
  }
  return ok({ input, project: project.value, others: [...(await ports.others(context))] });
}

/**
 * Saves the plan and freezes the input and non-secret configuration; an outside author's card gets the plan as a read-only answer and the run ends declined there, a planner that declines tells the card why and ends the run, and a reply that does not match goes back to the planner once.
 * @param ports The ports.
 * @param context The step's context, whose transaction the answer joins.
 * @param reply The planner's reply.
 * @returns The planned state, the jump that ends the run, or the stop.
 */
export async function planned(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    | z.infer<typeof Planned>
    | Jump<
        'plan' | 'ended',
        z.infer<typeof Planned> | z.infer<typeof Triaged> | z.infer<typeof Halt>
      >,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'plan', Triaged);
  if (!stored.ok) return stored;
  const read = reread('plan', reply, planReply(stored.value.project), stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: plan, state } = read.value;
  if ('decline' in plan) {
    const reason = plan.decline;
    const found = problem(errors, 'error_flow_declined', { step: 'plan', reason });
    return ok(await halted(ports, context, state, declinedText('plan', reason), found));
  }
  const frozen = freeze(state.input, state.project.configuration);
  if (state.input.trust !== 'team') {
    const operation = operationId(context.runId, 1);
    const write = {
      operationId: operation,
      target: state.input.item.upstreamId,
      slot: commentSlot('answer', context.runId),
      desired: plan.summary,
      queuedAt: ports.now(),
    } as const;
    await ports.owe(context, write);
    return ok(new Jump('ended', { halt: problem(errors, 'error_flow_read_only') }));
  }
  const planned = { ...state, plan, frozen };
  const started = await startParts(ports, context, planned);
  return started.ok ? ok(planned) : started;
}

/**
 * Reads the analyst's answer into the triaged state; one that does not parse goes back to the analyst once, and a second is a stop.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The analyst's reply.
 * @returns The triaged state with the analysis, the jump back to the analyst, or the stop.
 */
export async function analyzed(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<z.infer<typeof Triaged> | Jump<'analyze', z.infer<typeof Triaged>>, CallFailure>
> {
  const stored = await carried(ports, context, 'analyze', Triaged);
  if (!stored.ok) return stored;
  const read = reread('analyze', reply, Analysis, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  return ok({ ...read.value.state, analysis: read.value.value });
}
