import { ok, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import { z } from 'zod';
import { replanOf } from './implement';
import { freeze, Plan, PlanAsk, PlanDecline, PlanMove, type PlanPart, PlanWait } from './plan';
import {
  cutAtWord,
  type AddedRepository,
  type ChangeLine,
  type StoppedRepository,
} from '../shared/messages';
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
 * Pairs each other part's repository with the pull request it opened, and how it ended without one, when it has either yet.
 * @param state A planned state.
 * @param pulls The other runs of the change.
 * @returns Each part, in the plan's order.
 */
export function partsOf(state: z.infer<typeof Planned>, pulls: readonly PartPull[]): PartPull[] {
  return siblingsOf(state).map(
    (repository) =>
      pulls.find((entry) => entry.repository === repository) ?? {
        repository,
        url: null,
        ending: null,
      },
  );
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

/** The halts a member tells the other members of its change of, by how it ended: a decline, a decline that only followed another member's, a person's decision that nothing needs to change, a change another run or pull request already makes, and its pull request closed without a merge; the engine tells every other failure, with its fix, as it ends the run. */
const partEndings: ReadonlyMap<string, Pick<PartEnded, 'ending' | 'followed'>> = new Map([
  ['error_flow_declined', { ending: 'declined' }],
  ['error_flow_followed', { ending: 'declined', followed: true }],
  ['error_flow_decided', { ending: 'declined' }],
  ['error_change_covered', { ending: 'covered' }],
  ['error_pull_closed', { ending: 'closed' }],
]);

/**
 * Tells the other members of the run's change that it ended declined, covered or with its pull request closed, and why; any other ending the engine tells as it ends the run, and the port tells nobody for a run in no change.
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
  await ports.endPart(context, { ...ending, reason: cutAtWord(halt.message, partReasonLimit) });
}

/**
 * Says what the planner reads when parts ended declined: each part's ending and reason, and the rule to judge the change again.
 * @param heard The parts' endings.
 * @returns The text.
 */
function rejudgeText(heard: readonly HeardPart[]): string {
  return [
    ...heard.map(
      (part) =>
        `Another part of this change, in ${part.project}, ended ${part.ending}: ${part.reason}`,
    ),
    'A part that was declined often means the premise this change shares with it is wrong, already fixed, or no longer needed. Judge the change again: plan only what this repository still needs, or decline this change with that reason.',
  ].join('\n');
}

/**
 * Sends the plan back to the planner with the declines of other members that were premises of their own, so it judges again whether the change is still needed; a cover speaks only for its member's own slice, and a decline that followed another was judged with that one.
 * @param state A state past the checkout.
 * @param heard The parts' endings.
 * @returns The jump to the planner, or undefined once the run planned again as often as it may, and always for a part's run, which never plans.
 */
export function rejudged(
  state: z.infer<typeof Slotted>,
  heard: readonly HeardPart[],
): Jump<'plan', z.infer<typeof Triaged>> | undefined {
  if (state.input.part !== undefined) return undefined;
  const again = replanOf(state, rejudgeText(heard));
  return again === undefined ? undefined : new Jump('plan', again);
}

/**
 * Takes the endings the other members of the run's change told it and reads how each stands now, in the step's own transaction, so each ending is judged once, here; a run in one repository reads nothing.
 * @param ports The ports.
 * @param context The step's context.
 * @param state A reviewed state, or one past the verifier.
 * @returns The endings taken, and the state with each other member's outcome.
 */
export async function withOutcomes<State extends z.infer<typeof Reviewed>>(
  ports: CardPorts,
  context: LocalContext,
  state: State,
): Promise<{ readonly heard: readonly HeardPart[]; readonly state: State }> {
  if (siblingsOf(state).length === 0) return { heard: [], state };
  const heard = await ports.hearParts(context);
  const partOutcomes = partsOf(state, await ports.partsNow(context));
  return { heard, state: { ...state, partOutcomes } };
}

/**
 * Tells a decline that is a premise of its own from a cover, which speaks only for its member's slice, and from a decline that only followed another.
 * @param heard An ending another member told the run.
 * @returns True for a premise of its own.
 */
export function isPremise(heard: HeardPart): boolean {
  return heard.ending === 'declined' && heard.followed !== true;
}

/**
 * Takes the endings the other members of the run's change told it, for a step before the verifier, and keeps the declines that are premises of their own; a run in one repository reads nothing.
 * @param ports The ports.
 * @param context The step's context.
 * @param state A planned state.
 * @returns The premises taken, oldest first.
 */
export async function premisesOf(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Planned>,
): Promise<readonly HeardPart[]> {
  if (siblingsOf(state).length === 0) return [];
  return (await ports.hearParts(context)).filter(isPremise);
}

/** How a change across repositories stands for its card: whole once every other member opened its pull request or ended declined, covered or merged, stopped once one failed or its pull request closed without a merge, and waiting otherwise. */
export type ChangeStand = 'whole' | 'stopped' | 'waiting';

/**
 * Reads how every other member of the run's change stands, in the step's own transaction, for the run that planned it, which alone speaks for the card; a run in one repository and a part read nothing.
 * @param ports The ports.
 * @param context The step's context.
 * @param state A planned state.
 * @returns Each other member, in the plan's order.
 */
export async function membersOf(
  ports: Pick<CardPorts, 'partsNow'>,
  context: LocalContext,
  state: z.infer<typeof Planned>,
): Promise<PartPull[]> {
  if (state.input.part !== undefined || siblingsOf(state).length === 0) return [];
  return partsOf(state, await ports.partsNow(context));
}

/**
 * Tells a member that stopped the change: it failed, or its pull request closed without a merge.
 * @param member The member.
 * @returns True when it stopped.
 */
function stoppedMember(member: PartPull): boolean {
  return member.ending?.ending === 'failed' || member.ending?.ending === 'closed';
}

/**
 * Tells how a change across repositories stands from its other members, as `ChangeStand` says.
 * @param members The other members.
 * @returns How it stands.
 */
export function standOf(members: readonly PartPull[]): ChangeStand {
  if (members.some(stoppedMember)) return 'stopped';
  return members.every((member) => member.url !== null || member.ending !== null)
    ? 'whole'
    : 'waiting';
}

/**
 * Tells whether every other member of a change merged its pull request or ended declined or covered, so nothing is left to merge.
 * @param members The other members.
 * @returns True when nothing is left.
 */
export function mergedAll(members: readonly PartPull[]): boolean {
  return members.every((member) =>
    ['merged', 'declined', 'covered'].includes(member.ending?.ending ?? 'open'),
  );
}

/**
 * Tells whether every other member of a change is ready for review together: it told the run that planned the change that its pull request is ready, or it merged or ended declined or covered.
 * @param members The other members.
 * @returns True when every one is.
 */
export function readyAll(members: readonly PartPull[]): boolean {
  return members.every((member) => member.ready === true || mergedAll([member]));
}

/**
 * Lists the other members whose pull requests the run that planned the change cannot reach, since the forge each is on is mounted nowhere it can use, so each stays as its part left it.
 * @param ports The forges.
 * @param members The other members.
 * @returns Their repositories.
 */
export function apartOf(ports: Pick<CardPorts, 'forges'>, members: readonly PartPull[]): string[] {
  return members.flatMap((member) =>
    member.url !== null && member.mount !== undefined && !ports.forges.has(member.mount)
      ? [member.repository]
      : [],
  );
}

/**
 * The part of the plan a member's repository makes.
 * @param state A planned state.
 * @param repository The member's repository.
 * @returns The part, or undefined for one the plan does not name.
 */
function planPartOf(state: z.infer<typeof Planned>, repository: string): PlanPart | undefined {
  const project = state.project.neighbours.find(
    (neighbour) => neighbour.repository === repository,
  )?.project;
  return (state.plan.parts ?? []).find((part) => part.project === project);
}

/**
 * The lines a card's comment lists for a change across repositories: the run's own repository first, then each other member, each with how it stands and what the plan changes there.
 * @param state A planned state.
 * @param own How the run's own repository stands, such as its pull request's link.
 * @param members The other members.
 * @returns The lines.
 */
export function changeLines(
  state: z.infer<typeof Planned>,
  own: string,
  members: readonly PartPull[],
): ChangeLine[] {
  return [
    { repository: state.project.repository, stands: own, changes: state.plan.summary },
    ...members.map((member) => ({
      repository: member.repository,
      stands: partStatus(member),
      changes: member.url === null ? undefined : planPartOf(state, member.repository)?.summary,
    })),
  ];
}

/**
 * The repositories the plan added though the card names neither them nor their project, each with what the plan changes there as its reason.
 * @param state A planned state.
 * @returns The repositories, in the plan's order.
 */
export function addedOf(state: z.infer<typeof Planned>): AddedRepository[] {
  const card = `${state.input.item.title}\n${state.input.item.body}`.toLowerCase();
  return (state.plan.parts ?? []).flatMap((part) => {
    const repository = state.project.neighbours.find(
      (neighbour) => neighbour.project === part.project,
    )?.repository;
    if (repository === undefined) return [];
    const names = [part.project, repository, repository.split('/').at(-1) ?? repository];
    return names.some((name) => card.includes(name.toLowerCase()))
      ? []
      : [{ repository, because: part.summary }];
  });
}

/**
 * The members that stopped the change, each with why and what fixes it.
 * @param members The other members.
 * @returns The members that failed or whose pull request closed without a merge.
 */
export function stoppedOf(members: readonly PartPull[]): StoppedRepository[] {
  return members.flatMap((member) => {
    const ending = member.ending;
    if (ending === null || (ending.ending !== 'failed' && ending.ending !== 'closed')) return [];
    return [
      {
        repository: member.repository,
        ending: ending.ending,
        reason: ending.reason,
        fix: ending.fix,
      },
    ];
  });
}
