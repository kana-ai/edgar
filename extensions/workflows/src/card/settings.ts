import { ok, problem, type CallFailure, type Problem, type Result } from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import { ask, heard, optionsOf } from './questions';
import { withOutcomes } from './parts';
import { afterTriage } from './triage';
import { cleared, stoppedHeld, unvetted } from './vetting';
import { apart } from './review';
import { approveQuestion, stoppedText, triageOffReason } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import {
  ApproveOption,
  type ApproveAnswer,
  type Bounced,
  type Findings,
  type Halt,
  type ProjectFacts,
  type Reviewable,
  type Reviewed,
  type Seen,
  type Slotted,
  type StageSettings,
  type Triaged,
  type Vetted,
} from '../shared/state';
import { halted, moved } from './tracker';
import { carried } from '../shared/reply';

/** A stage of card.to-pr a person may approve before it starts. */
export type ApprovableStage = 'implement' | 'review' | 'bounce' | 'vet';

/** The person wait each approvable stage parks on. */
export const approvalWaits = {
  implement: 'approve-implement',
  review: 'approve-review',
  bounce: 'approve-bounce',
  vet: 'approve-vet',
} as const satisfies Record<ApprovableStage, string>;

/** The stages of card.to-pr a project may turn off or ask a person to approve first, by step name; every other stage always runs and starts without a person. */
const declared: ReadonlyMap<string, { readonly optional: boolean; readonly approvable: boolean }> =
  new Map([
    ['triage', { optional: true, approvable: false }],
    ['implement', { optional: false, approvable: true }],
    ['review', { optional: true, approvable: true }],
    ['bounce', { optional: true, approvable: true }],
    ['vet', { optional: true, approvable: true }],
  ]);

/** A stage's settings when the project names none: it runs, with no person first. */
const runs: StageSettings = { approval: 'none', enabled: true };

/** A stage's settings as a project file gives them. */
interface DeclaredStage {
  readonly agent?: string | undefined;
  readonly approval: 'none' | 'before';
  readonly enabled: boolean;
}

/**
 * Checks a project's `[stages]` at worker start: only triage, review, bounce and vet may be turned off, bounce runs only with review, only implement, review, bounce and vet can wait for an approval, and each agent named must be loaded.
 * @param project The project's name.
 * @param stages The project's stages, by step name.
 * @param agents The names of the loaded agents.
 * @returns Every problem found, none for sound settings.
 */
export function stageProblems(
  project: string,
  stages: Readonly<Record<string, DeclaredStage>>,
  agents: ReadonlySet<string>,
): readonly Problem[] {
  const found = Object.entries(stages).flatMap(([stage, settings]) => {
    const facts = { project, stage };
    const kind = declared.get(stage);
    return [
      ...(settings.enabled || kind?.optional === true
        ? []
        : [problem(errors, 'error_stage_required', facts)]),
      ...(settings.approval === 'none' || kind?.approvable === true
        ? []
        : [problem(errors, 'error_stage_approval_unsupported', facts)]),
      ...(settings.agent === undefined || agents.has(settings.agent)
        ? []
        : [problem(errors, 'error_stage_agent_unknown', { ...facts, agent: settings.agent })]),
    ];
  });
  const bounceAlone = stages.review?.enabled === false && stages.bounce?.enabled !== false;
  const needs = { project, stage: 'bounce', needs: 'review' };
  return bounceAlone ? [...found, problem(errors, 'error_stage_needs', needs)] : found;
}

/**
 * Reads one stage's settings from the project the run's first step kept.
 * @param project The project facts in the run's state.
 * @param stage The stage's step name.
 * @returns The settings, or the workflow's own when the project names none.
 */
function settingsOf(project: ProjectFacts, stage: string): StageSettings {
  return project.stages[stage] ?? runs;
}

/**
 * Lets triage run, or skips it when the project turns it off: the card is worked as given, so the run goes on to the analysis or the plan.
 * @param ports The ports.
 * @param context The step's context, whose transaction the status write joins.
 * @param state The seen state.
 * @returns The state for triage, or the jump past it.
 */
export async function triageGate(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Seen>,
): Promise<
  Result<z.infer<typeof Seen> | Jump<'analyze' | 'plan', z.infer<typeof Triaged>>, CallFailure>
> {
  if (settingsOf(state.project, 'triage').enabled) return ok(state);
  const { reask: _reask, ...seen } = state;
  await moved(ports, context, seen, 'working', 'edgar');
  return ok(
    new Jump(afterTriage(seen.project), { ...seen, reason: triageOffReason, replan: null }),
  );
}

/**
 * Starts a stage, asks a person first when the project asks approval before it and none was given in this run, or tells the caller the project turned it off.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param stage The stage.
 * @param state The state the stage starts with.
 * @returns The jump to the stage, the state the approval waits with, or undefined for a stage turned off.
 */
export async function gate<S extends z.infer<typeof Slotted>>(
  ports: CardPorts,
  context: LocalContext,
  stage: ApprovableStage,
  state: S,
): Promise<Jump<ApprovableStage, S> | S | undefined> {
  const settings = settingsOf(state.project, stage);
  if (!settings.enabled) return undefined;
  const waitStep = approvalWaits[stage];
  if (settings.approval === 'none' || state.asked.includes(waitStep)) return new Jump(stage, state);
  const options = optionsOf(ApproveOption.options);
  return ask(ports, context, state, {
    waitStep,
    ...approveQuestion(stage),
    options,
    consented: 'stage-approval',
  });
}

/**
 * Starts the implementer, after a person approved when the project asks that first; implement always runs.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The state the implementer starts with.
 * @returns The jump to implement, or the state the approval waits with.
 */
export async function implementGate(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Slotted>,
): Promise<
  Result<z.infer<typeof Slotted> | Jump<ApprovableStage, z.infer<typeof Slotted>>, CallFailure>
> {
  return ok((await gate(ports, context, 'implement', state)) ?? new Jump('implement', state));
}

/**
 * Starts a review round, or records the round as clean with no reviewer when the project turns review off, so the change goes on to the verifier.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The checked state.
 * @returns The jump to review, the state the approval waits with, or the jump that records the round.
 */
export async function reviewGate(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewable>,
): Promise<
  Result<
    | z.infer<typeof Reviewable>
    | Jump<ApprovableStage, z.infer<typeof Reviewable>>
    | Jump<'round', z.infer<typeof Bounced>>,
    CallFailure
  >
> {
  const gated = await gate(ports, context, 'review', state);
  if (gated !== undefined) return ok(gated);
  const { diff: _diff, delta: _delta, reask: _reask, ...verified } = state;
  const round = { ...verified, findings: [], upheld: [], dropped: [], unreviewed: null };
  return ok(new Jump('round', round));
}

/**
 * Starts the bouncer, or upholds every finding as the reviewer gave it, a finding the reviewer marked as one only a person can check kept apart, when the project turns the bouncer off, or when the reviewer raised none and the project's `bounce_without_findings` knob is off, so nothing is judged for nothing.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The state with the reviewer's findings.
 * @returns The jump to bounce, the state the approval waits with, or the jump that records the round.
 */
export async function bounceGate(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Findings>,
): Promise<
  Result<
    | z.infer<typeof Findings>
    | Jump<ApprovableStage, z.infer<typeof Findings>>
    | Jump<'round', z.infer<typeof Bounced>>,
    CallFailure
  >
> {
  const idle = state.findings.length === 0 && !state.project.knobs.bounceWithoutFindings;
  const gated = idle ? undefined : await gate(ports, context, 'bounce', state);
  if (gated !== undefined) return ok(gated);
  const { reask: _reask, ...found } = state;
  const round = { ...found, ...apart(found.findings), dropped: [], unreviewed: null };
  return ok(new Jump('round', round));
}

/**
 * Starts the verifier with how each other part of a change across repositories stands, taking every ending a part told the run so far, so each is judged once, here, or, when the project turns it off, clears the change as the plan rated it with nothing marked unproven, so protected paths and approvals still ask a person before the branch.
 * @param ports The ports.
 * @param context The step's context, whose transaction a question joins.
 * @param state The reviewed state.
 * @returns The jump to vet, the state the approval waits with, the jump to the evidence, the jump to the hold, the jump to the end for a replay, or the failure.
 */
export async function vetGate(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
): Promise<
  Result<
    | z.infer<typeof Reviewed>
    | Jump<ApprovableStage, z.infer<typeof Reviewed>>
    | Jump<'evidence' | 'hold' | 'ended', z.infer<typeof Vetted>>,
    CallFailure
  >
> {
  const { state: read } = await withOutcomes(ports, context, state);
  const gated = await gate(ports, context, 'vet', read);
  if (gated !== undefined) return ok(gated);
  const { reask: _reask, ...reviewed } = read;
  const vetting = stoppedHeld(unvetted(reviewed), reviewed);
  const next = await cleared(ports, context, { ...reviewed, vetting });
  if (!next.ok) return next;
  return ok(next.value instanceof Jump ? next.value : new Jump('hold', next.value));
}

/**
 * Follows a person's answer to a stage's approval: go starts the stage with the person's instruction kept for every later round; stop tells the card and ends the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param stage The stage.
 * @param schema The state the approval waited with.
 * @param answer The person's answer.
 * @returns The state for the stage, the jump to the end, or the failure.
 */
export async function approved<S extends z.infer<typeof Slotted>>(
  ports: CardPorts,
  context: LocalContext,
  stage: ApprovableStage,
  schema: z.ZodType<S>,
  answer: z.infer<typeof ApproveAnswer>,
): Promise<Result<S | Jump<'ended', z.infer<typeof Halt>>, CallFailure>> {
  const state = await carried(ports, context, approvalWaits[stage], schema);
  if (!state.ok) return state;
  if (answer.answer === 'go') {
    await moved(ports, context, state.value, 'working', 'edgar');
    return ok(heard(state.value, answer.text));
  }
  const found = problem(errors, 'error_flow_stopped', { question: `the approval before ${stage}` });
  return ok(await halted(ports, context, state.value, stoppedText, found));
}
