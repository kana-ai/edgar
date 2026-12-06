import { ok, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext, type StepContext } from '@edgar/engine';
import { z } from 'zod';
import { replanOf } from './implement';
import { freeze, Plan, PlanAsk, PlanDecline, PlanMove, type PlanPart } from './plan';
import { cutAtWord } from '../shared/messages';
import type { CardPorts, HeardPart, PartEnded, PartPull } from '../shared/ports';
import {
  type Halt,
  partReasonLimit,
  Planned,
  type ProjectFacts,
  type Reviewed,
  type RunInput,
  Seen,
  type Slotted,
  type Triaged,
} from '../shared/state';

/**
 * The shape a planner's reply is read with: a plan, whose parts each name another project of the workspace once, a question for a person, a move to another project, or a decline.
 * @param project The run's project, with the workspace's other projects.
 * @returns The schema.
 */
export function planReply(project: ProjectFacts) {
  const names = project.neighbours.map((neighbour) => neighbour.project);
  return z.union([PlanDecline, PlanMove, PlanAsk, Plan]).superRefine((value, context) => {
    if ('decline' in value || 'move' in value || 'ask' in value) return;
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
 * Pairs each other part's repository with the pull request it opened, and how it ended without one, when it has either yet.
 * @param state A planned state.
 * @param pulls The other runs of the change.
 * @returns Each part, in the plan's order.
 */
export function partsOf(state: z.infer<typeof Planned>, pulls: readonly PartPull[]): PartPull[] {
  return siblingsOf(state).map((repository) => {
    const pull = pulls.find((entry) => entry.repository === repository);
    return { repository, url: pull?.url ?? null, ending: pull?.ending ?? null };
  });
}

/**
 * Says how another part stands, in a few words: the pull request it opened, how it ended without one, or not opened yet.
 * @param part The part.
 * @param scrubbed Makes the link and the reason safe where they are written.
 * @returns The words.
 */
export function partStatus(part: PartPull, scrubbed: (text: string) => string = String): string {
  if (part.url !== null) return scrubbed(part.url);
  if (part.ending !== null) return `${part.ending.ending}: ${scrubbed(part.ending.reason)}`;
  return 'not opened yet';
}

/** The halts a part tells the run that planned its change of, by how it ended: a decline, a person's decision that nothing needs to change, and a change another run or pull request already makes. */
const partEndings: ReadonlyMap<string, PartEnded['ending']> = new Map([
  ['error_flow_declined', 'declined'],
  ['error_flow_decided', 'declined'],
  ['error_change_covered', 'covered'],
]);

/**
 * Tells the run that planned the change that this part ended declined or covered, and why; any other ending tells nothing, and the port tells nobody for a run that is no part.
 * @param ports The ports.
 * @param context The last step's context, whose transaction the signal joins.
 * @param halt The halt the run ends with.
 * @returns Once told, or at once for any other ending.
 */
export async function partEnded(
  ports: CardPorts,
  context: LocalContext,
  halt: z.infer<typeof Halt>['halt'],
): Promise<void> {
  const ending = partEndings.get(halt.code);
  if (ending === undefined) return;
  await ports.endPart(context, { ending, reason: cutAtWord(halt.message, partReasonLimit) });
}

/**
 * Says what the planner reads when parts ended declined or covered: each part's ending and reason, and the rule to judge the change again.
 * @param heard The parts' endings.
 * @returns The text.
 */
function rejudgeText(heard: readonly HeardPart[]): string {
  return [
    ...heard.map(
      (part) =>
        `Another part of this change, in ${part.project}, ended ${part.ending}: ${part.reason}`,
    ),
    'A part that was declined or covered often means the premise this change shares with it is wrong, already fixed, or no longer needed. Judge the change again: plan only what this repository still needs, or decline this change with that reason.',
  ].join('\n');
}

/**
 * Hears the endings the run's parts told it since it last listened, before the run pays for its next agent step, and sends the plan back to the planner once with each part's ending and reason, so it judges again whether the change is still needed; a run that planned again as often as it may goes on, and the verifier still sees how every part ended.
 * @param ports The ports.
 * @param context The step's context, whose transaction takes the endings.
 * @param state A state past the checkout.
 * @returns The jump to the planner, or undefined when no part told anything new or no replan is left.
 */
export async function rejudged(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Slotted>,
): Promise<Jump<'plan', z.infer<typeof Triaged>> | undefined> {
  const heard = await ports.hearParts(context);
  if (heard.length === 0) return undefined;
  const again = replanOf(state, rejudgeText(heard));
  return again === undefined ? undefined : new Jump('plan', again);
}

/**
 * Reads how each other part of the run's change stands now, for the verifier; a change in one repository reads nothing.
 * @param ports The ports.
 * @param context The step's context.
 * @param state A reviewed state.
 * @returns The state with each part's outcome, or the failure to read them.
 */
export async function withOutcomes<State extends z.infer<typeof Reviewed>>(
  ports: CardPorts,
  context: StepContext,
  state: State,
): Promise<Result<State, CallFailure>> {
  if (siblingsOf(state).length === 0) return ok(state);
  const pulls = await ports.parts(context);
  if (!pulls.ok) return pulls;
  return ok({ ...state, partOutcomes: partsOf(state, pulls.value) });
}
