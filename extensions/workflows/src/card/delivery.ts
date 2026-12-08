import { ok } from '@edgar/core';
import {
  defaultRetryPolicy,
  defineLocalStep,
  defineRemoteStep,
  defineWaitStep,
  DeployHeard,
  Jump,
  deploySignal,
  DeployWatch,
  pullSignal,
  PullWatch,
  type Step,
} from '@edgar/engine';
import { z } from 'zod';
import {
  cardAgents,
  cardAnswers,
  deployWaitSeconds,
  evidenceSeconds,
  mergeWaitSeconds,
  partsPollSeconds,
} from './catalog';
import { claimed, earlyClaimed, overlapCheckSeconds, overlapRechecked } from './claim';
import { earlyLanded, landedChecked } from './landed';
import { partEnded } from './parts';
import {
  behind,
  cycled,
  endOf,
  ended,
  heldHeard,
  merged,
  opened,
  partsMerged,
  readied,
  rechecked,
  reslotted,
  retook,
  watched,
} from './cycle';
import {
  agentStep,
  carry,
  checksSeconds,
  idempotent,
  personWait,
  pushSeconds,
} from '../shared/define';
import { deployed } from './deploy';
import { again, conflicted, resolved, unstuck } from './catchup';
import { ciHalted, recycled, repaired, unparked } from './ci';
import type { CardPorts } from '../shared/ports';
import { catchUpPrompt, repairPrompt, revetPrompt } from '../shared/prompts';
import { revetGate, revetRead, revetted } from './revet';
import {
  branched,
  branchFound,
  commitFound,
  committed,
  drafted,
  draftFound,
  paced,
  paceSeconds,
  repaced,
  repushed,
  repushFound,
} from './push';
import {
  Branched,
  Committed,
  Drafted,
  Halt,
  Handed,
  Moved,
  PartsMerging,
  Planned,
  PullClosed,
  PullConflict,
  PullHeld,
  PullPushed,
  PullPartEnded,
  PullReadied,
  Reviewable,
  Vetted,
} from '../shared/state';
import { Reply } from '../shared/reply';

/**
 * The count before the draft: under the pull request limits goes on to the draft; over them waits five minutes and counts again.
 * @param ports The ports.
 * @returns The steps.
 */
function paceSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    defineLocalStep({
      name: 'pace',
      stage: 6,
      kind: 'local',
      jumps: ['draft', 'ended'],
      input: Committed,
      output: z.union([Committed, Halt]),
      run: (context, state) => paced(ports, context, state),
    }),
    defineWaitStep({
      name: 'pace-wait',
      stage: 6,
      kind: 'wait',
      on: 'time',
      timeoutSeconds: paceSeconds,
      input: Committed,
      output: z.unknown(),
    }),
    defineLocalStep({
      name: 'pace-again',
      stage: 6,
      kind: 'local',
      jumps: ['pace'],
      input: z.unknown(),
      output: Committed,
      run: (context) => repaced(ports, context),
    }),
  ];
}

/**
 * The check against the pull requests merged since the run's base or closed lately, the claim of the branch, which ends a change one of them or another open run already makes before anything is pushed, and the silent wait, checked again every 30 minutes, for an open run that changes some of the same lines differently.
 * @param ports The ports.
 * @returns The steps.
 */
function claimSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    idempotent(
      'landed',
      6,
      { input: Vetted, output: Vetted },
      (state) => state.project.repository,
      (context, state, signal) => landedChecked(ports, context, state, signal),
    ),
    defineLocalStep({
      name: 'claim',
      stage: 6,
      kind: 'local',
      jumps: ['ended', 'overlap-wait', 'branch', 'slot'],
      input: Vetted,
      output: z.union([Vetted, Planned, Halt]),
      run: (context, state) => claimed(ports, context, state),
    }),
    defineWaitStep({
      name: 'overlap-wait',
      stage: 6,
      kind: 'wait',
      on: 'time',
      timeoutSeconds: overlapCheckSeconds,
      outlivesDeadline: true,
      input: Vetted,
      output: z.unknown(),
    }),
    defineLocalStep({
      name: 'overlap-again',
      stage: 6,
      kind: 'local',
      jumps: ['landed'],
      input: z.unknown(),
      output: Vetted,
      run: (context) => overlapRechecked(ports, context, 'overlap-wait', Vetted, 'landed'),
    }),
  ];
}

/**
 * The same check as before the claim, run once the change passed its first verify and before its first review round, so a change another already makes ends before any review is paid: the read of the change's lines and of the pull requests merged or closed lately, the check against them and the other open runs, which claims nothing, and the same silent wait, checked again every 30 minutes, for an open run that changes some of the same lines differently.
 * @param ports The ports.
 * @returns The steps.
 */
export function earlySteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    idempotent(
      'early-landed',
      4,
      { input: Reviewable, output: Reviewable },
      (state) => state.project.repository,
      (context, state, signal) => earlyLanded(ports, context, state, signal),
    ),
    defineLocalStep({
      name: 'early-overlap',
      stage: 4,
      kind: 'local',
      jumps: ['ended', 'early-wait', 'stage-review', 'slot'],
      input: Reviewable,
      output: z.union([Reviewable, Planned, Halt]),
      run: (context, state) => earlyClaimed(ports, context, state),
    }),
    defineWaitStep({
      name: 'early-wait',
      stage: 4,
      kind: 'wait',
      on: 'time',
      timeoutSeconds: overlapCheckSeconds,
      outlivesDeadline: true,
      input: Reviewable,
      output: z.unknown(),
    }),
    defineLocalStep({
      name: 'early-again',
      stage: 4,
      kind: 'local',
      jumps: ['early-landed'],
      input: z.unknown(),
      output: Reviewable,
      run: (context) => overlapRechecked(ports, context, 'early-wait', Reviewable, 'early-landed'),
    }),
  ];
}

/**
 * The check against closed pull requests and the claim of the branch, then branch, commit and draft, each journaled before the call that makes it final and looked up after a lost answer; before the draft, a run over the pull request limit waits and counts again.
 * @param ports The ports.
 * @returns The steps.
 */
export function draftSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  const lookup = { kind: 'remote', delivery: 'lookup', retry: defaultRetryPolicy } as const;
  return [
    ...claimSteps(ports),
    defineRemoteStep({
      ...lookup,
      name: 'branch',
      stage: 6,
      display: 'commit',
      input: Vetted,
      output: Branched,
      target: (state) => state.project.repository,
      call: (context, state, _key, signal) => branched(ports, context, state, signal),
      lookup: (context, _key, signal) => branchFound(ports, context, signal),
    }),
    defineRemoteStep({
      ...lookup,
      name: 'commit',
      stage: 6,
      display: 'commit',
      runSeconds: pushSeconds,
      input: Branched,
      output: Committed,
      target: (state) => state.branch,
      call: (_context, state, _key, signal) => committed(ports, state, signal),
      lookup: (context, _key, signal) => commitFound(ports, context, signal),
    }),
    ...paceSteps(ports),
    defineRemoteStep({
      ...lookup,
      name: 'draft',
      stage: 6,
      input: Committed,
      output: Drafted,
      target: (state) => state.branch,
      call: (context, state, _key, signal) => drafted(ports, context, state, signal),
      lookup: (context, _key, signal) => draftFound(ports, context, signal),
    }),
    defineLocalStep({
      name: 'opened',
      stage: 6,
      kind: 'local',
      show: true,
      input: Drafted,
      output: Drafted,
      run: async (_context, state) => opened(state),
    }),
  ];
}

/**
 * The CI cycles: each rerun is counted, and the third cycle repeats until the reruns `max_repairs` allows are spent or CI decides; a real failure goes on to the fixer, and a decided stage to the verifier's second look before ready.
 * @param ports The ports.
 * @returns The steps.
 */
export function ciSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  const cycle = (name: string) =>
    idempotent(
      name,
      7,
      { input: Drafted, output: Drafted },
      (state) => state.head,
      (context, state, signal, key) => cycled(ports, context, state, signal, key),
    );
  return [
    cycle('ci-1'),
    cycle('ci-2'),
    cycle('ci-3'),
    defineLocalStep({
      name: 'ci-next',
      stage: 7,
      kind: 'local',
      jumps: ['ci-3', 'retake', 'ci-park'],
      input: Drafted,
      output: Drafted,
      run: (context, state) => recycled(ports, context, state),
    }),
  ];
}

/**
 * The CI repair: the fixer gets the failing check's log, its change runs the project's checks and is pushed, and CI starts over on the new head; past `max_repairs` fixes, or on the fixer's refusal, the run parks on a person with no limit.
 * @param ports The ports.
 * @returns The steps.
 */
export function repairSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    agentStep('ci-fix', 7, cardAgents.fix, Drafted, repairPrompt),
    defineLocalStep({
      name: 'ci-fixed',
      stage: 7,
      kind: 'local',
      show: true,
      jumps: ['ci-fix', 'ci-park'],
      input: Reply,
      output: Drafted,
      run: (context, reply) => repaired(ports, context, reply),
    }),
    idempotent(
      'ci-verify',
      7,
      { input: Drafted, output: Drafted },
      (state) => state.slot.path,
      (context, state, signal) => rechecked(ports, context, state, signal),
      checksSeconds,
    ),
    defineRemoteStep({
      kind: 'remote',
      delivery: 'lookup',
      retry: defaultRetryPolicy,
      name: 'ci-push',
      stage: 7,
      display: 'commit',
      runSeconds: pushSeconds,
      input: Drafted,
      output: Drafted,
      target: (state) => state.branch,
      call: (_context, state, _key, signal) => repushed(ports, state, signal),
      lookup: (context, _key, signal) => repushFound(ports, context, signal),
    }),
    defineLocalStep({
      name: 'ci-again',
      stage: 7,
      kind: 'local',
      jumps: ['ci-1', 'catch-up-merge', 'catch-up-park'],
      input: Drafted,
      output: Drafted,
      run: (context, state) => again(ports, context, state),
    }),
    ...parkSteps(ports),
  ];
}

/**
 * The park a CI repair waits on with no limit, and the person's answer.
 * @param ports The ports.
 * @returns The steps.
 */
function parkSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    personWait('ci-park', 7, Drafted, cardAnswers['ci-park']),
    defineLocalStep({
      name: 'ci-answered',
      stage: 7,
      kind: 'local',
      show: true,
      jumps: ['ci-fix', 'retake', 'ended'],
      input: cardAnswers['ci-park'],
      output: z.union([Drafted, Halt]),
      run: (context, answer) => unparked(ports, context, answer),
    }),
  ];
}

/**
 * The catch-up of a ready pull request that conflicts with its base: the base merged into a checkout of its head, never a rebase, the merger for the conflicts git leaves, then the CI repair's checks and push as a merge commit, and CI, ready and the merge wait again; a second failed catch-up parks on a person with no limit.
 * @param ports The ports.
 * @returns The steps.
 */
export function catchUpSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    idempotent(
      'catch-up-merge',
      7,
      { input: Drafted, output: Drafted },
      (state) => state.branch,
      (context, state, signal) => behind(ports, context, state, signal),
      checksSeconds,
    ),
    defineLocalStep({
      name: 'catch-up-merged',
      stage: 7,
      kind: 'local',
      jumps: ['ci-verify'],
      input: Drafted,
      output: Drafted,
      run: async (_context, state) => conflicted(state),
    }),
    agentStep('catch-up', 7, cardAgents.catchUp, Drafted, catchUpPrompt),
    carry('caught-up', 7, Drafted, (context, reply) => resolved(ports, context, reply), [
      'ci-verify',
      'catch-up',
      'catch-up-merge',
      'catch-up-park',
    ]),
    personWait('catch-up-park', 7, Drafted, cardAnswers['catch-up-park']),
    defineLocalStep({
      name: 'catch-up-answered',
      stage: 7,
      kind: 'local',
      show: true,
      jumps: ['catch-up-merge', 'ended'],
      input: cardAnswers['catch-up-park'],
      output: z.union([Drafted, Halt]),
      run: (context, answer) => unstuck(ports, context, answer),
    }),
  ];
}

/**
 * The verifier's second look at a change it held, once the repository's CI passed on the head, or at any change once a part of it ended declined: the gate that skips it without a session for any other change or a head already judged, the checkout put exactly at that head with what CI reported on it read once per head, the verifier with the vet stage's agent and timeout, and the reading of its answer, which goes on to ready.
 * @param ports The ports.
 * @returns The steps.
 */
function revetSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    defineLocalStep({
      name: 'revet-gate',
      stage: 7,
      kind: 'local',
      jumps: ['ready'],
      input: Drafted,
      output: Drafted,
      run: (context, state) => revetGate(ports, context, state),
    }),
    idempotent(
      'revet-read',
      7,
      { input: Drafted, output: Drafted },
      (state) => state.head,
      (context, state, signal) => revetRead(ports, context, state, signal),
      checksSeconds,
    ),
    agentStep('revet', 7, cardAgents.verify, Drafted, revetPrompt, 'vet'),
    carry('revetted', 7, Drafted, (context, reply) => revetted(ports, context, reply), ['revet']),
  ];
}

/**
 * A push a revision or a review of the pull request handed over: a checkout of its head, then CI from the start, so the verifier and ready decide afresh on that head as on the first; a pull request merged or closed meanwhile goes back to the merge wait, which hears it.
 * @param ports The ports.
 * @returns The steps.
 */
function handedSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    idempotent(
      'pushed-slot',
      7,
      { input: Drafted, output: z.union([Drafted, PullWatch]) },
      (state) => state.head,
      (context, state, signal) => reslotted(ports, context, state, signal),
      checksSeconds,
    ),
    defineLocalStep({
      name: 'pushed-next',
      stage: 7,
      kind: 'local',
      jumps: ['ci-1', 'merge'],
      input: z.union([Drafted, PullWatch]),
      output: z.union([Drafted, PullWatch]),
      run: async (_context, state) =>
        ok('pull' in state ? new Jump('ci-1', state) : new Jump('merge', state)),
    }),
  ];
}

/** The forge's word, or a push handed over, that ends the merge wait. */
const PullWord = z.union([
  PullClosed,
  PullConflict,
  PullPushed,
  PullReadied,
  PullPartEnded,
  PullHeld,
]);

/** Every jump a word on the pull request can take the run to. */
const wordJumps = [
  'ended',
  'catch-up-merge',
  'pushed-slot',
  'merge',
  'ready',
  'deploy',
  'parts-wait',
  'held',
] as const;

/**
 * The wait of a held draft's question, which no run asks any more, and what ends it: it still hears every word on its pull request, as the merge wait does, for as long.
 * shortcut: kept for runs an earlier release left waiting on that question, remove once no run waits at `held`.
 * @param ports The ports.
 * @returns The steps.
 */
function heldSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    defineWaitStep({
      name: 'held',
      stage: 8,
      kind: 'wait',
      on: 'person',
      signal: pullSignal,
      timeoutSeconds: mergeWaitSeconds,
      outlivesDeadline: true,
      endsBy: endOf,
      input: PullWatch,
      output: z.union([cardAnswers.held, PullWord]),
    }),
    defineLocalStep({
      name: 'held-heard',
      stage: 8,
      kind: 'local',
      show: true,
      jumps: wordJumps,
      input: z.union([cardAnswers.held, PullWord]),
      output: z.union([DeployWatch, PullClosed, Halt, Drafted, PullWatch, PartsMerging]),
      run: (context, word) => heldHeard(ports, context, word),
    }),
  ];
}

/**
 * The evidence again when a push changed what it shows, and the end of the run once a stopped CI repair's evidence is in the body.
 * @param ports The ports.
 * @returns The steps.
 */
function retakeSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    idempotent(
      'retake',
      7,
      { input: Drafted, output: Drafted },
      (state) => state.head,
      (context, state, signal) => retook(ports, context, state, signal),
      evidenceSeconds,
    ),
    defineLocalStep({
      name: 'retake-stop',
      stage: 7,
      kind: 'local',
      jumps: ['ended'],
      input: Drafted,
      output: z.union([Drafted, Halt]),
      run: async (context, state) =>
        ok(state.stopping === true ? await ciHalted(ports, context, state) : state),
    }),
  ];
}

/**
 * A handed-over push, the evidence again when a push changed what it shows, the verifier's second look, ready, which goes straight back to the merge wait for a pull request merged or closed meanwhile, and the wait for a person to merge.
 * @param ports The ports.
 * @returns The steps.
 */
export function mergeSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    ...handedSteps(ports),
    ...retakeSteps(ports),
    ...revetSteps(ports),
    idempotent(
      'ready',
      7,
      { input: Drafted, output: z.union([Drafted, PullWatch]) },
      (state) => String(state.pull.number),
      (context, state, signal) => readied(ports, context, state, signal),
    ),
    defineLocalStep({
      name: 'ready-next',
      stage: 7,
      kind: 'local',
      jumps: ['merge'],
      input: z.union([Drafted, PullWatch]),
      output: z.union([Drafted, PullWatch]),
      run: async (_context, state) => ok('pull' in state ? state : new Jump('merge', state)),
    }),
    defineLocalStep({
      name: 'watch',
      stage: 8,
      kind: 'local',
      show: true,
      jumps: ['ended'],
      input: Drafted,
      output: z.union([PullWatch, Halt]),
      run: (context, state) => watched(ports, context, state),
    }),
    defineWaitStep({
      name: 'merge',
      stage: 8,
      kind: 'wait',
      on: 'signal',
      signal: pullSignal,
      timeoutSeconds: mergeWaitSeconds,
      outlivesDeadline: true,
      endsBy: endOf,
      input: PullWatch,
      output: PullWord,
    }),
  ];
}

/**
 * The wait of the run that planned a change across repositories for the other members to merge after its own merged first, and the read of how they stand after each wait.
 * @param ports The ports.
 * @returns The steps.
 */
function partsSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    defineWaitStep({
      name: 'parts-wait',
      stage: 8,
      kind: 'wait',
      on: 'time',
      timeoutSeconds: partsPollSeconds,
      input: PartsMerging,
      output: z.unknown(),
    }),
    defineLocalStep({
      name: 'parts-merged',
      stage: 8,
      kind: 'local',
      jumps: ['deploy', 'ended', 'parts-wait'],
      input: z.unknown(),
      output: z.union([DeployWatch, PullClosed, PartsMerging]),
      run: (context) => partsMerged(ports, context),
    }),
  ];
}

/**
 * The forge's word on the card, the wait of the run that planned a change across repositories for the other members to merge after its own merged first, as `partsSteps` says, and the last step, which ends every run: succeeded on a merge or for a replay the verifier read, or stopped with the problem an earlier step handed on after its comment; a member of a change across repositories that ends declined, covered or with its pull request closed tells the others why.
 * @param ports The ports.
 * @returns The steps.
 */
export function endSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    defineLocalStep({
      name: 'merged',
      stage: 8,
      kind: 'local',
      show: true,
      jumps: wordJumps,
      input: PullWord,
      output: z.union([DeployWatch, PullClosed, Halt, Drafted, PullWatch, PartsMerging]),
      run: (context, closed) => merged(ports, context, closed),
    }),
    ...heldSteps(ports),
    ...partsSteps(ports),
    defineWaitStep({
      name: 'deploy',
      stage: 8,
      kind: 'wait',
      on: 'signal',
      signal: deploySignal,
      outlivesDeadline: true,
      timeoutSeconds: deployWaitSeconds,
      input: DeployWatch,
      output: DeployHeard,
    }),
    defineLocalStep({
      name: 'deployed',
      stage: 8,
      kind: 'local',
      show: true,
      input: DeployHeard,
      output: PullClosed,
      run: (context, heard) => deployed(ports, context, heard),
    }),
    defineLocalStep({
      name: 'ended',
      stage: 8,
      kind: 'local',
      show: true,
      input: z.union([Halt, PullClosed, Handed, Moved, Vetted]),
      output: z.union([PullClosed, Handed, Moved, Vetted]),
      run: async (context, outcome) => {
        if ('halt' in outcome) await partEnded(ports, context, outcome.halt);
        return ended(outcome);
      },
    }),
  ];
}
