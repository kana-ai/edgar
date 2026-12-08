import type { CallFailure, Problem, Result } from '@edgar/core';
import {
  defineLocalStep,
  defineWaitStep,
  defineWorkflow,
  type Jump,
  type LocalContext,
  type Step,
  type Workflow,
} from '@edgar/engine';
import { z } from 'zod';
import { cardAgents, cardAnswers, cardWorkflow, evidenceSeconds } from './catalog';
import { collected } from './collect';
import {
  agentStep,
  carry,
  checksSeconds,
  closingWait,
  idempotent,
  personWait,
} from '../shared/define';
import {
  catchUpSteps,
  ciSteps,
  draftSteps,
  earlySteps,
  endSteps,
  mergeSteps,
  repairSteps,
} from './delivery';
import { withHearings } from './hearing';
import { answered, checked, decided, fixed, restored, unblocked } from './loop';
import { asked, Confirmed, confirmed, namedAgain, triaged } from './triage';
import { released, vetted } from './vetting';
import type { CardPorts } from '../shared/ports';
import {
  analyzePrompt,
  bouncePrompt,
  fixPrompt,
  implementPrompt,
  planPrompt,
  reviewPrompt,
  triagePrompt,
  vetPrompt,
} from '../shared/prompts';
import {
  type ApprovableStage,
  approvalWaits,
  approved,
  bounceGate,
  implementGate,
  reviewGate,
  triageGate,
  vetGate,
} from './settings';
import {
  ApproveAnswer,
  Asking,
  Bounced,
  Deciding,
  Findings,
  Halt,
  Handed,
  Moved,
  Implemented,
  Planned,
  Proved,
  Refused,
  Reviewable,
  Reviewed,
  RunInput,
  Seen,
  Slotted,
  Triaged,
  Vetted,
  PlanWaiting,
} from '../shared/state';
import { verified } from './checks';
import { implemented, proved, slotted } from './implement';
import { checkedPlan, PlanChecked } from './proof';
import { analyzed, consulted, planned, replanned, reseen, seen } from './intake';
import { recentRead } from './landed';
import { openRead } from './open';
import { bounced, judged, reviewed } from './review';
import { savedRound } from './history';
import { Reply } from '../shared/reply';
import { waitSeconds } from '../verdicts/triage';
import { planWaitSeconds } from './plan';
import { planOpen, planOverlap } from './overlap';
import { overlapCheckSeconds, overlapRechecked } from './claim';

/**
 * The reads before triage: the pull requests merged or closed lately, and the open pull requests of the workspace's repositories.
 * @param ports The ports.
 * @returns The steps.
 */
function readSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    idempotent(
      'recent',
      0,
      { input: Seen, output: Seen },
      (state) => state.project.repository,
      (context, state, signal) => recentRead(ports, context, state, signal),
    ),
    idempotent(
      'open',
      0,
      { input: Seen, output: Seen },
      (state) => state.project.repository,
      (context, state, signal) => openRead(ports, context, state, signal),
    ),
  ];
}

/**
 * The gate that skips triage when the project turns it off, triage, the check of the commits a decline cites, and the reading of triage's answer.
 * @param ports The ports.
 * @returns The steps.
 */
function triageSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    defineLocalStep({
      name: 'stage-triage',
      stage: 0,
      kind: 'local',
      show: true,
      jumps: ['analyze', 'plan'],
      input: Seen,
      output: z.union([Seen, Triaged]),
      run: (context, state) => triageGate(ports, context, state),
    }),
    agentStep('triage', 0, cardAgents.triage, Seen, triagePrompt),
    idempotent(
      'confirmed',
      0,
      { input: Reply, output: Confirmed },
      () => 'triage',
      (context, reply, signal) => confirmed(ports, context, reply, signal),
    ),
    defineLocalStep({
      name: 'triaged',
      stage: 0,
      kind: 'local',
      jumps: ['analyze', 'plan', 'ended', 'triage', 'triage-wait', 'named-wait'],
      input: Confirmed,
      output: z.union([Triaged, Asking, Halt, Handed, Moved, Seen]),
      run: (context, reply) => triaged(ports, context, reply),
    }),
  ];
}

/**
 * The wait triage takes for an earlier run of the project that may fix the same thing and has not planned yet, and the step after it, which reads the other cards again and goes back to triage.
 * @param ports The ports.
 * @returns The steps.
 */
function triageWaitSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    defineWaitStep({
      name: 'triage-wait',
      stage: 0,
      kind: 'wait',
      on: 'time',
      timeoutSeconds: waitSeconds,
      input: Seen,
      output: z.unknown(),
    }),
    defineLocalStep({
      name: 'triage-again',
      stage: 0,
      kind: 'local',
      jumps: ['triage'],
      input: z.unknown(),
      output: Seen,
      run: (context) => reseen(ports, context),
    }),
  ];
}

/**
 * The wait triage takes on a live earlier run a scanner finding's refused decline named, its deadline clock stopped, and the step after it, which reads the other cards again and waits again or goes back to triage.
 * @param ports The ports.
 * @returns The steps.
 */
function namedWaitSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    defineWaitStep({
      name: 'named-wait',
      stage: 0,
      kind: 'wait',
      on: 'time',
      timeoutSeconds: overlapCheckSeconds,
      outlivesDeadline: true,
      input: Seen,
      output: z.unknown(),
    }),
    defineLocalStep({
      name: 'named-again',
      stage: 0,
      kind: 'local',
      jumps: ['triage', 'named-wait'],
      input: z.unknown(),
      output: Seen,
      run: (context) => namedAgain(ports, context),
    }),
  ];
}

/**
 * The wait for a person's decision the planner asked for, and the reading of it, which goes back to the planner, or moves the card to another project and ends the run.
 * @param ports The ports.
 * @returns The steps.
 */
function decisionSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    closingWait('plan-ask', 1, Deciding, cardAnswers['plan-ask']),
    defineLocalStep({
      name: 'plan-answered',
      stage: 1,
      kind: 'local',
      show: true,
      jumps: ['plan', 'ended'],
      input: cardAnswers['plan-ask'].nullable(),
      output: z.union([Triaged, Moved, Halt]),
      run: (context, answer) => consulted(ports, context, answer),
    }),
  ];
}

/**
 * The timed wait a planner blocked only by time takes, and the step after it, which waits again while the time is still ahead and then goes back to the planner; neither tells anyone or moves the card.
 * @param ports The ports.
 * @returns The steps.
 */
function planWaitSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    defineWaitStep({
      name: 'plan-wait',
      stage: 1,
      kind: 'wait',
      on: 'time',
      timeoutSeconds: planWaitSeconds,
      input: PlanWaiting,
      output: z.unknown(),
    }),
    defineLocalStep({
      name: 'plan-again',
      stage: 1,
      kind: 'local',
      jumps: ['plan', 'plan-wait'],
      input: z.unknown(),
      output: z.union([Triaged, PlanWaiting]),
      run: (context) => replanned(ports, context),
    }),
  ];
}

/**
 * The planner and what reads its reply: `plan-confirmed` checks the proof of a move it answered through the forge, and `planned` follows the reply, which may jump to the planner's timed wait.
 * @param ports The ports.
 * @returns The steps.
 */
function planSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    agentStep('plan', 1, cardAgents.plan, Triaged, planPrompt),
    idempotent(
      'plan-confirmed',
      1,
      { input: Reply, output: PlanChecked },
      () => 'plan',
      (context, reply, signal) => checkedPlan(ports, context, reply, signal),
    ),
    defineLocalStep({
      name: 'planned',
      stage: 1,
      kind: 'local',
      jumps: ['ended', 'plan', 'plan-ask', 'plan-wait'],
      input: PlanChecked,
      output: z.union([Planned, Halt, Triaged, Deciding, Moved, PlanWaiting]),
      run: (context, reply) => planned(ports, context, reply),
    }),
    ...planOverlapSteps(ports),
  ];
}

/**
 * The check after the plan for an earlier open run already making the same change, the timed wait it may take for that run, and the step after it, which checks again.
 * @param ports The ports.
 * @returns The steps.
 */
function planOverlapSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    idempotent(
      'plan-open',
      1,
      { input: Planned, output: Planned },
      (state) => state.project.repository,
      (context, state, signal) => planOpen(ports, context, state, signal),
    ),
    defineLocalStep({
      name: 'plan-overlap',
      stage: 1,
      kind: 'local',
      jumps: ['plan-overlap-wait', 'slot'],
      input: Planned,
      output: Planned,
      run: (context, state) => planOverlap(ports, context, state),
    }),
    defineWaitStep({
      name: 'plan-overlap-wait',
      stage: 1,
      kind: 'wait',
      on: 'time',
      timeoutSeconds: overlapCheckSeconds,
      outlivesDeadline: true,
      input: Planned,
      output: z.unknown(),
    }),
    defineLocalStep({
      name: 'plan-overlap-again',
      stage: 1,
      kind: 'local',
      jumps: ['plan-open'],
      input: z.unknown(),
      output: Planned,
      run: (context) => overlapRechecked(ports, context, 'plan-overlap-wait', Planned, 'plan-open'),
    }),
  ];
}

/**
 * The steps from the card to the run's checkout: seen, the read of the pull requests merged or closed lately, the read of the open pull requests of the workspace's repositories, triage, the question triage may ask a person first, the wait triage may take for an earlier run to plan, the decision the planner may ask a person for, the wait the planner may take for a time, the analysis a project may turn on, plan, slot.
 * @param ports The ports.
 * @returns The steps.
 */
function changeSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    defineLocalStep({
      name: 'seen',
      stage: 0,
      kind: 'local',
      jumps: ['slot'],
      input: RunInput,
      output: z.union([Seen, Planned]),
      run: (context, input) => seen(ports, context, input),
    }),
    ...readSteps(ports),
    ...triageSteps(ports),
    personWait('ask', 0, Asking, cardAnswers.ask),
    defineLocalStep({
      name: 'asked',
      stage: 0,
      kind: 'local',
      show: true,
      jumps: ['analyze', 'plan', 'ended'],
      input: cardAnswers.ask,
      output: z.union([Triaged, Halt]),
      run: (context, answer) => asked(ports, context, answer),
    }),
    ...triageWaitSteps(ports),
    ...namedWaitSteps(ports),
    ...decisionSteps(ports),
    ...planWaitSteps(ports),
    agentStep('analyze', 1, cardAgents.analyze, Triaged, analyzePrompt),
    carry('analyzed', 1, Triaged, (context, reply) => analyzed(ports, context, reply), ['analyze']),
    ...planSteps(ports),
    idempotent(
      'slot',
      2,
      { input: Planned, output: Slotted },
      (state) => state.project.repository,
      (context, state, signal) => slotted(ports, context, state, signal),
      checksSeconds,
    ),
  ];
}

/**
 * Implement with its proof on base and verify, then, before the first review round, the check for another change that already makes it; a refusal goes back to the implementer until it repeats or the attempts run out, which sends the plan back to the planner, and ends the run declined once the run planned again as often as it may; the park after it is kept for runs waiting there at the upgrade.
 * @param ports The ports.
 * @returns The steps.
 */
function implementSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  const outcome = z.union([Proved, Refused]);
  return [
    ...gateSteps(ports, 'implement'),
    agentStep('implement', 3, cardAgents.implement, Slotted, implementPrompt),
    carry(
      'implemented',
      3,
      z.union([Implemented, Triaged, Halt, Slotted, Refused]),
      (context, reply) => implemented(ports, context, reply),
      ['plan', 'ended', 'implement', 'checked'],
    ),
    idempotent(
      'base',
      3,
      { input: Implemented, output: outcome },
      (state) => state.slot.base,
      (context, state, signal) => proved(ports, context, state, signal),
      checksSeconds,
    ),
    verifyStep(ports),
    defineLocalStep({
      name: 'checked',
      stage: 4,
      kind: 'local',
      show: true,
      jumps: ['review', 'implement', 'plan', 'ended', 'early-landed', 'slot'],
      input: z.union([Reviewable, Refused]),
      output: z.union([Reviewable, Slotted, Triaged, Halt, Planned]),
      run: (context, state) => checked(ports, context, state),
    }),
    ...earlySteps(ports),
    closingWait('blocked', 4, Slotted, cardAnswers.blocked),
    defineLocalStep({
      name: 'unblocked',
      stage: 4,
      kind: 'local',
      jumps: ['implement', 'stage-review', 'plan', 'ended'],
      input: cardAnswers.blocked.nullable(),
      output: z.union([Slotted, Reviewable, Triaged, Halt]),
      run: (context, answer) => unblocked(ports, context, answer),
    }),
  ];
}

/**
 * Builds verify: the project's checks on the proved change, which hand on the diff for the reviewer or the refusal.
 * @param ports The ports.
 * @param check Runs the checks; card.to-pr's own when left out.
 * @returns The step.
 */
export function verifyStep(
  ports: CardPorts,
  check: typeof verified = verified,
): Step<unknown, unknown> {
  return idempotent(
    'verify',
    4,
    { input: z.union([Proved, Refused]), output: z.union([Reviewable, Refused]) },
    (state) => state.slot.path,
    (context, state, signal) => check(ports, context, state, signal),
    checksSeconds,
  );
}

/** A stage gate: its stage number, the state it starts from and hands on, the steps it may jump to, and what it decides. */
interface Gate<S, O, T extends string> {
  readonly stage: number;
  readonly input: z.ZodType<S>;
  readonly output: z.ZodType<O>;
  readonly jumps: readonly T[];
  readonly run: (context: LocalContext, state: S) => Promise<Result<O | Jump<T, O>, CallFailure>>;
}

/**
 * The steps before a stage a project may turn off or ask a person to approve first: the gate that starts it, skips it or asks, the wait for the person, and the reading of the answer, which starts the stage or ends the run.
 * @param ports The ports.
 * @param key The stage.
 * @param gate The gate.
 * @returns The steps.
 */
export function approvalSteps<S extends z.infer<typeof Slotted>, O, T extends string>(
  ports: CardPorts,
  key: ApprovableStage,
  gate: Gate<S, O, T>,
): readonly Step<unknown, unknown>[] {
  const { stage, input } = gate;
  return [
    defineLocalStep({ name: `stage-${key}`, kind: 'local', show: true, ...gate }),
    personWait(approvalWaits[key], stage, input, ApproveAnswer),
    defineLocalStep({
      name: `approved-${key}`,
      stage,
      kind: 'local',
      show: true,
      jumps: ['ended'],
      input: ApproveAnswer,
      output: z.union([input, Halt]),
      run: (context, answer) => approved(ports, context, key, input, answer),
    }),
  ];
}

/**
 * The gate, the approval wait and the answer before one of the stages a project may turn off or ask approval for.
 * @param ports The ports.
 * @param key The stage.
 * @returns The steps.
 */
function gateSteps(ports: CardPorts, key: ApprovableStage): readonly Step<unknown, unknown>[] {
  switch (key) {
    case 'implement':
      return approvalSteps(ports, key, {
        stage: 3,
        input: Slotted,
        output: Slotted,
        jumps: ['implement'],
        run: (context, state) => implementGate(ports, context, state),
      });
    case 'review':
      return approvalSteps(ports, key, {
        stage: 5,
        input: Reviewable,
        output: z.union([Reviewable, Bounced]),
        jumps: ['review', 'round'],
        run: (context, state) => reviewGate(ports, context, state),
      });
    case 'bounce':
      return approvalSteps(ports, key, {
        stage: 5,
        input: Findings,
        output: z.union([Findings, Bounced]),
        jumps: ['bounce', 'round'],
        run: (context, state) => bounceGate(ports, context, state),
      });
    case 'vet':
      return approvalSteps(ports, key, {
        stage: 6,
        input: Reviewed,
        output: z.union([Reviewed, Vetted]),
        jumps: ['vet', 'evidence', 'hold', 'ended'],
        run: (context, state) => vetGate(ports, context, state),
      });
    default:
      key satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * One review round up to its facts: the review and bounce gates, reviewer, bouncer and the round's record; each workflow that reviews decides after it.
 * @param ports The ports.
 * @param prompt Builds the reviewer's prompt; card.to-pr's when left out.
 * @param record Records the round; the facts alone when left out.
 * @returns The steps.
 */
export function roundSteps(
  ports: CardPorts,
  prompt: typeof reviewPrompt = reviewPrompt,
  record: typeof judged = judged,
): readonly Step<unknown, unknown>[] {
  return [
    ...gateSteps(ports, 'review'),
    agentStep('review', 5, cardAgents.review, Reviewable, prompt),
    carry(
      'reviewed',
      5,
      z.union([Findings, Bounced, Reviewable]),
      (context, reply) => reviewed(ports, context, reply),
      ['round', 'review'],
    ),
    ...gateSteps(ports, 'bounce'),
    agentStep('bounce', 5, cardAgents.bounce, Findings, bouncePrompt),
    carry(
      'bounced',
      5,
      z.union([Bounced, Findings]),
      (context, reply) => bounced(ports, context, reply),
      ['bounce'],
    ),
    idempotent(
      'round',
      5,
      { input: Bounced, output: Reviewed },
      (state) => state.slot.path,
      (context, state, signal) => record(ports, context, state, signal),
    ),
  ];
}

/**
 * One review round: reviewer, bouncer, the round's facts with the local commit that saves the change or its fixes, and the decision after them, which goes on to the fixer, the evidence or, for a loop stuck short of clean, back to the planner.
 * @param ports The ports.
 * @returns The steps.
 */
function reviewSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    ...roundSteps(ports, reviewPrompt, savedRound),
    defineLocalStep({
      name: 'decided',
      stage: 5,
      kind: 'local',
      show: true,
      jumps: ['collect', 'fix', 'verify', 'plan', 'ended'],
      input: Reviewed,
      output: z.union([Reviewed, Proved, Triaged, Halt]),
      run: (context, state) => decided(ports, context, state),
    }),
  ];
}

/**
 * The fixer, which jumps back to verify and so to the next review, or for a refusal back to the planner, the park a stuck loop waited on before this release, kept for runs waiting there at the upgrade, and the step that puts back the last reviewed tree after a refusal once the run planned again as often as it may, which goes on to the evidence.
 * @param ports The ports.
 * @returns The steps.
 */
function fixSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    agentStep('fix', 5, cardAgents.fix, Reviewed, fixPrompt),
    defineLocalStep({
      name: 'fixed',
      stage: 5,
      kind: 'local',
      show: true,
      jumps: ['verify', 'plan', 'ended', 'fix', 'restore'],
      input: Reply,
      output: z.union([Proved, Reviewed, Triaged, Halt]),
      run: (context, reply) => fixed(ports, context, reply),
    }),
    closingWait('park', 5, Reviewed, cardAnswers.park),
    defineLocalStep({
      name: 'answered',
      stage: 5,
      kind: 'local',
      show: true,
      jumps: ['collect', 'fix', 'verify', 'plan', 'ended'],
      input: cardAnswers.park.nullable(),
      output: z.union([Reviewed, Proved, Triaged, Halt]),
      run: (context, answer) => answered(ports, context, answer),
    }),
    idempotent(
      'restore',
      5,
      { input: Reviewed, output: Reviewed },
      (state) => state.slot.path,
      (context, state, signal) => restored(ports, context, state, signal),
      checksSeconds,
    ),
  ];
}

/**
 * The verifier, after the checks passed and the review loop ended: first the evidence the mounted providers collect, which the verifier and the person asked are told of; ship and hold go on to the branch, a hold's pull request staying a draft, and a protected path or an approval parks on a person with no limit; a replay ends before the branch, also with the verifier off. The evidence step collects only for a run that was past the first when this release adopted it.
 * @param ports The ports.
 * @returns The steps.
 */
function vetSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    idempotent(
      'collect',
      6,
      { input: Reviewed, output: Reviewed },
      (state) => state.slot.path,
      (context, state, signal) => collected(ports, context, state, signal),
      evidenceSeconds,
    ),
    ...gateSteps(ports, 'vet'),
    agentStep('vet', 6, cardAgents.verify, Reviewed, (state) => vetPrompt(state, true)),
    carry(
      'vetted',
      6,
      z.union([Vetted, Reviewed]),
      (context, reply) => vetted(ports, context, reply),
      ['evidence', 'vet', 'ended'],
    ),
    closingWait('hold', 6, Vetted, cardAnswers.hold),
    defineLocalStep({
      name: 'released',
      stage: 6,
      kind: 'local',
      show: true,
      jumps: ['hold', 'ended'],
      input: cardAnswers.hold.nullable(),
      output: z.union([Vetted, Halt]),
      run: (context, answer) => released(ports, context, answer),
    }),
    idempotent(
      'evidence',
      6,
      { input: Vetted, output: Vetted },
      (state) => state.slot.path,
      (context, state, signal) => collected(ports, context, state, signal),
      evidenceSeconds,
    ),
  ];
}

/**
 * The card.to-pr workflow: from a card to a pull request a person merges, ready, or a draft that says why when the verifier held the change or no check ran on it, caught up with its base when it conflicts. Every outside effect comes through the ports; the forge, and so the push credentials, is called only from remote steps on the host, never from an agent. An implementer or review loop that gets stuck, a fixer that refuses and a change that grows past the knobs send the plan back to the planner in the same checkout, at most `maxReplans` times a run, and the run ends declined only once those are spent; the CI repair parks on a person past `max_repairs`. Every agent step after the plan is heard first, as `withHearings` says, so a part of a change across repositories that was declined reaches the run before it pays for the next agent step. Every run ends at the last step, after the card was told how it ended.
 * @param ports Every outside effect.
 * @returns The checked workflow, or the first problem with its definition.
 */
export function cardToPr(ports: CardPorts): Result<Workflow, Problem> {
  return defineWorkflow({
    name: cardWorkflow,
    steps: withHearings(ports, [
      ...changeSteps(ports),
      ...implementSteps(ports),
      ...reviewSteps(ports),
      ...fixSteps(ports),
      ...vetSteps(ports),
      ...draftSteps(ports),
      ...ciSteps(ports),
      ...repairSteps(ports),
      ...catchUpSteps(ports),
      ...mergeSteps(ports),
      ...endSteps(ports),
    ]),
  });
}
