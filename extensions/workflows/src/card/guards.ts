import { err, ok, problem, protectedPaths, type CallFailure, type Result } from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import { verifyFrozen } from './plan';
import type { CardPorts } from '../shared/ports';
import {
  Planned,
  slotFacts,
  stop,
  type ProjectFacts,
  type RunInput,
  type Stop,
} from '../shared/state';

/** A planned state, with the checkout once the run has one and the verifier's verdict once it read the change. */
type Frozen = z.infer<typeof Planned> & {
  readonly slot?: z.infer<typeof slotFacts>;
  readonly vetting?: unknown;
};

/**
 * Reads the project as it is now; when its configuration changed since the plan froze it, the run goes on with the project as it was then, as a run stays on the release it started on, so a change to the workspace never ends a run in flight. Only a new gate this run would really pass without stops it: a new approval while the verifier has not yet read the change, since the question before the branch asks for the frozen approvals only, or a newly protected path the change already touches. A protected path the change does not touch, an approval at a gate the run already passed, and new checks or settings leave it going.
 * shortcut: the run keeps the frozen checks and settings and says nothing of the change; tell the card once a person needs to know a run used an older configuration.
 * @param ports The ports.
 * @param context The step's context.
 * @param state A state the plan froze.
 * @param signal Stops the read of the checkout.
 * @returns The project as the plan froze it, or the stop for a new gate this run would pass without, or the failure to read it.
 */
export async function current(
  ports: CardPorts,
  context: StepContext,
  state: Frozen,
  signal: AbortSignal,
): Promise<Result<ProjectFacts, CallFailure>> {
  const project = await ports.project(context);
  if (!project.ok) return project;
  const checked = verifyFrozen(state.frozen, {
    input: state.input,
    configuration: project.value.configuration,
  });
  if (checked.ok) return ok(project.value);
  const frozen = state.project;
  const gate = project.value.approvals.some((name) => !frozen.approvals.includes(name));
  if (gate && state.vetting === undefined) return err(stop(checked.error));
  const globs = project.value.protected.filter((glob) => !frozen.protected.includes(glob));
  if (globs.length === 0 || state.slot === undefined) return ok(frozen);
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) return tree;
  const touched = protectedPaths(state.slot.path, globs, tree.value.changed);
  return touched.length > 0 ? err(stop(checked.error)) : ok(frozen);
}

/**
 * Refuses a run whose card's author is outside the team before any step that pushes or checks out.
 * @param state Any state.
 * @returns Nothing, or the read-only stop.
 */
export function teamOnly(state: {
  readonly input: { readonly trust: RunInput['trust'] };
}): Result<void, Stop> {
  return state.input.trust === 'team'
    ? ok(undefined)
    : err(stop(problem(errors, 'error_flow_read_only')));
}
