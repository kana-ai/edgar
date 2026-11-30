import type { CallFailure, CallKey, Problem, Result } from '@edgar/core';
import {
  defaultRetryPolicy,
  defineAgentStep,
  defineLocalStep,
  defineRemoteStep,
  defineWaitStep,
  defineWorkflow,
  DeployHeard,
  deploySignal,
  DeployWatch,
  PullWatch,
  pullSignal,
  type AgentStep,
  type Jump,
  type LocalContext,
  type LocalStep,
  type RemoteStep,
  type StageCap,
  type Step,
  type StepContext,
  type WaitStep,
  type Workflow,
} from '@edgar/engine';
import { z } from 'zod';
import { collected } from './collect';
import { behind, cycled, ended, merged, opened, readied, rechecked, watched } from './cycle';
import { deployed } from './deploy';
import {
  again,
  answered,
  asked,
  checked,
  conflicted,
  confirmed,
  Confirmed,
  decided,
  fixed,
  recycled,
  released,
  repaired,
  resolved,
  triaged,
  unblocked,
  unparked,
  unstuck,
  vetted,
} from './loop';
import type { CardPorts } from '../shared/ports';
import {
  analyzePrompt,
  bouncePrompt,
  catchUpPrompt,
  fixPrompt,
  implementPrompt,
  planPrompt,
  reasked,
  repairPrompt,
  reviewPrompt,
  triagePrompt,
  vetPrompt,
} from '../shared/prompts';
import {
  branched,
  branchFound,
  commitFound,
  committed,
  draftFound,
  drafted,
  paced,
  paceSeconds,
  repaced,
  repushed,
  repushFound,
} from './push';
import {
  approvalWaits,
  approved,
  bounceGate,
  implementGate,
  reviewGate,
  triageGate,
  vetGate,
  type ApprovableStage,
} from './settings';
import {
  ApproveAnswer,
  AskAnswer,
  Asking,
  Bounced,
  Branched,
  Committed,
  Drafted,
  Findings,
  Halt,
  HoldAnswer,
  Implemented,
  ParkAnswer,
  Planned,
  Proved,
  PullClosed,
  PullConflict,
  Refused,
  RetryAnswer,
  Reviewable,
  Reviewed,
  RunInput,
  Seen,
  Slotted,
  Triaged,
  Vetted,
  type Reask,
  type StageSettings,
} from '../shared/state';
import {
  analyzed,
  bounced,
  implemented,
  judged,
  planned,
  proved,
  Reply,
  reviewed,
  seen,
  slotted,
  verified,
} from './steps';

/** The name card.to-pr runs under. */
export const cardWorkflow = 'card.to-pr';

/**
 * The claim cap that keeps at most `triage_concurrency` card runs in triage at once: held runs with no step past stage 0, where triage and its question are.
 * @param limit The most card runs in triage at once.
 * @returns The stage cap the engine claims under.
 */
export function triageCap(limit: number): StageCap {
  return { workflow: cardWorkflow, below: 1, limit };
}

/** The agents card.to-pr runs, by role; each names an AGENT.md in the workspace. */
export const cardAgents = {
  triage: 'triage',
  analyze: 'analyst',
  plan: 'planner',
  implement: 'implementer',
  review: 'reviewer',
  bounce: 'bouncer',
  fix: 'fixer',
  verify: 'verifier',
  catchUp: 'merger',
} as const satisfies Record<string, string>;

/** The answer each person wait of card.to-pr reads, by wait step, so an answer is checked before it is kept. */
export const cardAnswers = {
  ask: AskAnswer,
  blocked: RetryAnswer,
  park: ParkAnswer,
  hold: HoldAnswer,
  'ci-park': RetryAnswer,
  'catch-up-park': RetryAnswer,
  'approve-implement': ApproveAnswer,
  'approve-review': ApproveAnswer,
  'approve-bounce': ApproveAnswer,
  'approve-vet': ApproveAnswer,
};

/** How long a run waits for a person to merge or close its pull request, past the run's deadline, so a team member's comments revise it all that time. */
export const mergeWaitSeconds = 14 * 24 * 60 * 60;

/** How long a run waits for its merged fix to run before the engine gives up; past the longest `wait_days` a project can name, so the deploy watch says it is overdue first. */
export const deployWaitSeconds = 30 * 24 * 60 * 60;

/** The minutes one turn of a stage may run when its project names none, as the configuration's default stage timeout. */
const defaultTimeoutMinutes = 240;

/**
 * Builds an agent step whose output is the model's last reply; a reply sent back to it gets its problems after the prompt, and the agent and timeout the project's `[stages]` name for it, as the run's first step kept them, run it in place of the step's own; a stage with no table when the run started keeps the default timeout, so a table added later does not move it.
 * @param name The step name.
 * @param stage The stage.
 * @param agent The agent.
 * @param input The input's schema.
 * @param prompt Builds the prompt from the input.
 * @returns The agent step.
 */
export function agentStep<
  I extends {
    readonly reask?: Reask | undefined;
    readonly project?: { readonly stages: Readonly<Record<string, StageSettings>> };
  },
>(
  name: string,
  stage: number,
  agent: string,
  input: z.ZodType<I>,
  prompt: (value: I) => string,
): AgentStep<I, Reply> {
  return defineAgentStep({
    name,
    stage,
    kind: 'agent',
    agent,
    retry: defaultRetryPolicy,
    input,
    output: Reply,
    task: (value) => {
      const settings = value.project?.stages[name];
      const kept = settings === undefined ? defaultTimeoutMinutes : settings.timeoutMinutes;
      const timeoutMinutes = value.project === undefined ? undefined : kept;
      return {
        prompt: reasked(name, value.reask, prompt(value)),
        agent: settings?.agent ?? agent,
        ...(timeoutMinutes === undefined ? {} : { timeoutMinutes }),
      };
    },
  });
}

/** How long the steps that ready a checkout or run project checks may take: every setup step or check of a project, each limited to an hour like a CI job, one after another. */
export const checksSeconds = 4 * 3600;

/**
 * Builds a remote step whose target dedupes on the call key, or whose effect is a read.
 * @param name The step name.
 * @param stage The stage.
 * @param schemas The input and output schemas.
 * @param target Names the outside object from the input.
 * @param call Makes the call; it gets the step's call key, which a send after a lost answer repeats, so it can find what the earlier send made.
 * @param runSeconds How long one call may run, for work that takes minutes; a short call's limit without it.
 * @returns The remote step.
 */
export function idempotent<I, O>(
  name: string,
  stage: number,
  schemas: { readonly input: z.ZodType<I>; readonly output: z.ZodType<O> },
  target: (input: I) => string,
  call: (
    context: StepContext,
    input: I,
    signal: AbortSignal,
    key: CallKey,
  ) => Promise<Result<O, CallFailure>>,
  runSeconds?: number,
): RemoteStep<I, O> {
  return defineRemoteStep({
    name,
    stage,
    kind: 'remote',
    delivery: 'idempotent',
    ...(runSeconds === undefined ? {} : { runSeconds }),
    retry: defaultRetryPolicy,
    ...schemas,
    target,
    call: (context, input, key, signal) => call(context, input, signal, key),
  });
}

/**
 * Builds a local step that reads an agent's reply with the state stored before it; hidden on the timeline, since the agent's row shows what the reply said.
 * @param name The step name.
 * @param stage The stage.
 * @param output The output schema.
 * @param run Reads the reply.
 * @param jumps The steps it may jump to.
 * @returns The local step.
 */
export function carry<O, T extends string = never>(
  name: string,
  stage: number,
  output: z.ZodType<O>,
  run: (context: LocalContext, reply: Reply) => Promise<Result<O | Jump<T, O>, CallFailure>>,
  jumps: readonly T[] = [],
): LocalStep<Reply, O, T> {
  return defineLocalStep({
    name,
    stage,
    kind: 'local',
    jumps,
    input: Reply,
    output,
    run,
  });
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
      jumps: ['analyze', 'plan', 'ended', 'triage'],
      input: Confirmed,
      output: z.union([Triaged, Asking, Halt, Seen]),
      run: (context, reply) => triaged(ports, context, reply),
    }),
  ];
}

/**
 * The steps from the card to the run's checkout: seen, triage, the question triage may ask a person first, the analysis a project may turn on, plan, slot.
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
    agentStep('analyze', 1, cardAgents.analyze, Triaged, analyzePrompt),
    carry('analyzed', 1, Triaged, (context, reply) => analyzed(ports, context, reply), ['analyze']),
    agentStep('plan', 1, cardAgents.plan, Triaged, planPrompt),
    carry(
      'planned',
      1,
      z.union([Planned, Halt, Triaged]),
      (context, reply) => planned(ports, context, reply),
      ['ended', 'plan'],
    ),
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
 * Implement with its proof on base and verify; a refusal goes back to the implementer until it repeats or the attempts run out, then parks on a person with no limit.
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
      jumps: ['review', 'implement', 'ended'],
      input: z.union([Reviewable, Refused]),
      output: z.union([Reviewable, Slotted, Halt]),
      run: (context, state) => checked(ports, context, state),
    }),
    personWait('blocked', 4, Slotted, cardAnswers.blocked),
    defineLocalStep({
      name: 'unblocked',
      stage: 4,
      kind: 'local',
      jumps: ['implement', 'ended'],
      input: cardAnswers.blocked,
      output: z.union([Slotted, Halt]),
      run: (context, answer) => unblocked(ports, context, answer),
    }),
  ];
}

/**
 * Builds verify: the project's checks on the proved change, which hand on the diff for the reviewer or the refusal.
 * @param ports The ports.
 * @returns The step.
 */
export function verifyStep(ports: CardPorts): Step<unknown, unknown> {
  return idempotent(
    'verify',
    4,
    { input: z.union([Proved, Refused]), output: z.union([Reviewable, Refused]) },
    (state) => state.slot.path,
    (context, state, signal) => verified(ports, context, state, signal),
    checksSeconds,
  );
}

/**
 * Builds a wait for a person's answer with no limit, the only way a stuck loop ends.
 * @param name The step name.
 * @param stage The stage.
 * @param input The state the run parks with.
 * @param output The answer's schema.
 * @returns The wait step.
 */
export function personWait<I, O>(
  name: string,
  stage: number,
  input: z.ZodType<I>,
  output: z.ZodType<O>,
): WaitStep<I, O> {
  return defineWaitStep({
    name,
    stage,
    kind: 'wait',
    on: 'person',
    timeoutSeconds: null,
    input,
    output,
  });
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
function approvalSteps<S extends z.infer<typeof Slotted>, O, T extends string>(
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
        jumps: ['vet', 'evidence', 'hold'],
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
 * @returns The steps.
 */
export function roundSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    ...gateSteps(ports, 'review'),
    agentStep('review', 5, cardAgents.review, Reviewable, reviewPrompt),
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
      (context, state, signal) => judged(ports, context, state, signal),
    ),
  ];
}

/**
 * One review round: reviewer, bouncer, the round's facts and the decision after them.
 * @param ports The ports.
 * @returns The steps.
 */
function reviewSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    ...roundSteps(ports),
    defineLocalStep({
      name: 'decided',
      stage: 5,
      kind: 'local',
      show: true,
      jumps: ['vet', 'park'],
      input: Reviewed,
      output: Reviewed,
      run: (context, state) => decided(ports, context, state),
    }),
  ];
}

/**
 * The fixer, which jumps back to verify and so to the next review, and the park a stuck loop waits on with no limit.
 * @param ports The ports.
 * @returns The steps.
 */
export function fixSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    agentStep('fix', 5, cardAgents.fix, Reviewed, fixPrompt),
    defineLocalStep({
      name: 'fixed',
      stage: 5,
      kind: 'local',
      show: true,
      jumps: ['verify', 'park', 'fix'],
      input: Reply,
      output: z.union([Proved, Reviewed]),
      run: (context, reply) => fixed(ports, context, reply),
    }),
    personWait('park', 5, Reviewed, cardAnswers.park),
    defineLocalStep({
      name: 'answered',
      stage: 5,
      kind: 'local',
      show: true,
      jumps: ['fix', 'verify', 'ended'],
      input: cardAnswers.park,
      output: z.union([Reviewed, Proved, Halt]),
      run: (context, answer) => answered(ports, context, answer),
    }),
  ];
}

/**
 * The verifier, after the checks passed and the review loop ended: ship goes on to the evidence the mounted providers collect, then the branch; hold parks on a person with no limit.
 * @param ports The ports.
 * @returns The steps.
 */
function vetSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    ...gateSteps(ports, 'vet'),
    agentStep('vet', 6, cardAgents.verify, Reviewed, vetPrompt),
    carry(
      'vetted',
      6,
      z.union([Vetted, Reviewed]),
      (context, reply) => vetted(ports, context, reply),
      ['evidence', 'vet'],
    ),
    personWait('hold', 6, Vetted, cardAnswers.hold),
    defineLocalStep({
      name: 'released',
      stage: 6,
      kind: 'local',
      show: true,
      jumps: ['ended'],
      input: cardAnswers.hold,
      output: z.union([Vetted, Halt]),
      run: (context, answer) => released(ports, context, answer),
    }),
    idempotent(
      'evidence',
      6,
      { input: Vetted, output: Vetted },
      (state) => state.slot.path,
      (context, state, signal) => collected(ports, context, state, signal),
    ),
  ];
}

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
 * Branch, commit and draft, each journaled before the call that makes it final and looked up after a lost answer; before the draft, a run over the pull request limit waits and counts again.
 * @param ports The ports.
 * @returns The steps.
 */
function draftSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  const lookup = { kind: 'remote', delivery: 'lookup', retry: defaultRetryPolicy } as const;
  return [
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
      call: (_context, state, _key, signal) => drafted(ports, state, signal),
      lookup: (context, _key, signal) => draftFound(ports, context, signal),
    }),
    defineLocalStep({
      name: 'opened',
      stage: 6,
      kind: 'local',
      show: true,
      input: Drafted,
      output: Drafted,
      run: (context, state) => opened(ports, context, state),
    }),
  ];
}

/**
 * The CI cycles: each rerun is counted, and the third cycle repeats until the reruns `max_repairs` allows are spent or CI decides; a real failure goes on to the fixer, and a decided stage to ready.
 * @param ports The ports.
 * @returns The steps.
 */
function ciSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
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
      jumps: ['ci-3', 'ready', 'ci-park'],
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
function repairSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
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
      jumps: ['ci-fix', 'ended'],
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
function catchUpSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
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
 * Ready, and the wait for a person to merge.
 * @param ports The ports.
 * @returns The steps.
 */
function mergeSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    idempotent(
      'ready',
      7,
      { input: Drafted, output: Drafted },
      (state) => String(state.pull.number),
      (context, state, signal) => readied(ports, context, state, signal),
    ),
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
      input: PullWatch,
      output: z.union([PullClosed, PullConflict]),
    }),
  ];
}

/**
 * The forge's word on the card, and the last step, which ends every run: succeeded on a merge, or stopped with the problem an earlier step handed on after its comment.
 * @param ports The ports.
 * @returns The steps.
 */
function endSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    defineLocalStep({
      name: 'merged',
      stage: 8,
      kind: 'local',
      show: true,
      jumps: ['ended', 'catch-up-merge'],
      input: z.union([PullClosed, PullConflict]),
      output: z.union([DeployWatch, PullClosed, Halt, Drafted]),
      run: (context, closed) => merged(ports, context, closed),
    }),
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
      input: z.union([Halt, PullClosed]),
      output: PullClosed,
      run: async (_context, outcome) => ended(outcome),
    }),
  ];
}

/**
 * The card.to-pr workflow: from a card to a ready pull request a person merges, caught up with its base when it conflicts. Every outside effect comes through the ports; the forge, and so the push credentials, is called only from remote steps on the host, never from an agent. Each loop stops when stuck or when its limit (`max_attempts`, `review_passes`, `max_repairs`) is spent, and parks on a person. Every run ends at the last step, after the card was told how it ended.
 * @param ports Every outside effect.
 * @returns The checked workflow, or the first problem with its definition.
 */
export function cardToPr(ports: CardPorts): Result<Workflow, Problem> {
  return defineWorkflow({
    name: cardWorkflow,
    steps: [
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
    ],
  });
}
