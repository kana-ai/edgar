import { ok, type CallFailure, type Result } from '@edgar/core';
import type { LocalContext } from '@edgar/engine';
import { z } from 'zod';
import { freeze, Plan, PlanAsk, PlanDecline, PlanMove, type PlanPart, PlanWait } from './plan';
import type { CardPorts, PartPull } from '../shared/ports';
import { Planned, type ProjectFacts, type RunInput, Seen } from '../shared/state';

/**
 * The shape a planner's reply is read with: a plan, whose parts each name another project of the workspace once, a question for a person, a move to another project, a decline, or a wait for a time.
 * @param project The run's project, with the workspace's other projects.
 * @returns The schema.
 */
export function planReply(project: ProjectFacts) {
  const names = project.neighbours.map((neighbour) => neighbour.project);
  return z.union([PlanDecline, PlanMove, PlanAsk, PlanWait, Plan]).superRefine((value, context) => {
    if ('decline' in value || 'move' in value || 'ask' in value || 'wait' in value) return;
    const named = new Set<string>();
    for (const [index, part] of (value.parts ?? []).entries()) {
      const known = names.includes(part.project);
      if (!known || named.has(part.project))
        context.addIssue({
          code: 'custom',
          path: ['parts', index, 'project'],
          message: known
            ? 'names a project another part names already'
            : `is not another project of this workspace; one of: ${names.join(', ') || 'none'}`,
        });
      named.add(part.project);
    }
  });
}

/**
 * The plan one part's run works to: the change's title, kind and risk, with the part's own paths and summary, and no tests of its own to name.
 * @param plan The change's plan.
 * @param part The part.
 * @returns The part's plan.
 */
function partPlan(plan: Plan, part: PlanPart): Plan {
  const { parts: _parts, tests: _tests, ...shared } = plan;
  return { ...shared, tests: [], paths: part.paths, summary: part.summary };
}

/**
 * Starts one linked run for each part of a team card's change in another project's repository, each told the repositories of the others, so every part gets its own checkout, checks and pull request.
 * @param ports The ports.
 * @param context The planned step's context, whose transaction the runs join.
 * @param state The planned state.
 * @returns Once every part's run exists, or the failure.
 */
export async function startParts(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Planned>,
): Promise<Result<undefined, CallFailure>> {
  const parts = state.plan.parts ?? [];
  if (state.input.trust !== 'team' || state.input.part !== undefined) return ok(undefined);
  const repositories = siblingsOf(state);
  for (const [index, part] of parts.entries()) {
    const siblings = [
      state.project.repository,
      ...repositories.filter((_, other) => other !== index),
    ];
    const input: RunInput = {
      trust: 'team',
      item: state.input.item,
      riders: [],
      base: null,
      part: { of: context.runId, reason: state.reason, plan: partPlan(state.plan, part), siblings },
    };
    const started = await ports.startPart(context, { project: part.project, input });
    if (!started.ok) return started;
  }
  return ok(undefined);
}

/**
 * The state a part's run starts its checkout from: the plan the change's run gave it, frozen with its own project's configuration, past triage and planning, which the change's run did.
 * @param seen The part's seen state.
 * @param part What the change's run gave it.
 * @returns The planned state.
 */
export function partPlanned(
  seen: z.infer<typeof Seen>,
  part: NonNullable<RunInput['part']>,
): z.infer<typeof Planned> {
  return {
    ...seen,
    reason: part.reason,
    replan: null,
    plan: part.plan,
    frozen: freeze(seen.input, seen.project.configuration),
  };
}

/**
 * The repositories of the other parts of the run's change, none for a change in one repository.
 * @param state A planned state.
 * @returns The repositories, in the plan's order.
 */
export function siblingsOf(state: z.infer<typeof Planned>): readonly ProjectFacts['repository'][] {
  if (state.input.part !== undefined) return state.input.part.siblings;
  return (state.plan.parts ?? []).flatMap(
    (part) =>
      state.project.neighbours.find((neighbour) => neighbour.project === part.project)
        ?.repository ?? [],
  );
}

/**
 * Pairs each other part's repository with the pull request it opened, when it has one yet.
 * @param state A planned state.
 * @param pulls The pull requests the change's other runs opened.
 * @returns Each part, in the plan's order.
 */
export function partsOf(
  state: z.infer<typeof Planned>,
  pulls: readonly PartPull[],
): readonly { readonly repository: string; readonly url: string | null }[] {
  return siblingsOf(state).map((repository) => ({
    repository,
    url: pulls.find((pull) => pull.repository === repository)?.url ?? null,
  }));
}
