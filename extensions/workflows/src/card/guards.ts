import { err, ok, problem, type CallFailure, type Result } from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '@edgar/agents';
import { verifyFrozen } from './plan';
import type { CardPorts } from '../shared/ports';
import { Planned, stop, type ProjectFacts, type RunInput, type Stop } from '../shared/state';

/**
 * Reads the project as it is now; when its configuration changed since the plan froze it, the run goes on with the project as it was then, as a run stays on the release it started on, so a change to the workspace never ends a run in flight. A change that adds a protected path or an approval stops the run instead, since a run never goes on without a gate its project now asks for.
 * shortcut: the run keeps the frozen checks and settings and says nothing of the change; tell the card once a person needs to know a run used an older configuration.
 * @param ports The ports.
 * @param context The step's context.
 * @param state A state the plan froze.
 * @returns The project as the plan froze it, or the stop for an added gate, or the failure to read it.
 */
export async function current(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Planned>,
): Promise<Result<ProjectFacts, CallFailure>> {
  const project = await ports.project(context);
  if (!project.ok) return project;
  const checked = verifyFrozen(state.frozen, {
    input: state.input,
    configuration: project.value.configuration,
  });
  if (checked.ok) return ok(project.value);
  const frozen = state.project;
  const added =
    project.value.protected.some((path) => !frozen.protected.includes(path)) ||
    project.value.approvals.some((gate) => !frozen.approvals.includes(gate));
  return added ? err(stop(checked.error)) : ok(frozen);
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
