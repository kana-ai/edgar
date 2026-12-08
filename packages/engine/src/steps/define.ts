import { createHash } from 'node:crypto';
import {
  callKey,
  err,
  ok,
  problem,
  type CallFailure,
  type CallKey,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import type { z } from 'zod';
import type { RetryPolicy } from '../budget/budget';
import { errors } from '../error';

/** What every step body may read about where it runs; shortcut: a logger and credentials come with the runtime port. */
export interface StepContext {
  readonly runId: RunId;
  readonly step: string;
}

/** A local step's context: the outcome commit's transaction, so its writes land with the step's result or not at all. */
export interface LocalContext extends StepContext {
  readonly transaction: DatabaseTransaction;
}

/** The work an agent step hands to the runtime port: the prompt, the agent that runs it when the run's settings name one in place of the step's own, and the minutes one turn may run when the run's settings keep them. */
export interface AgentTask {
  readonly prompt: string;
  readonly agent?: string;
  readonly timeoutMinutes?: number;
}

interface StepBase<I, O> {
  readonly name: string;
  readonly stage: number;
  readonly input: z.ZodType<I>;
  readonly output: z.ZodType<O>;
}

/** What a local step returns to send the run to another step of its workflow, which gets the output as its input. */
export class Jump<T extends string, O> {
  readonly goto: T;
  readonly output: O;

  /**
   * Names the step the run goes to next and the output it hands over.
   * @param goto A step the jumping step declares in its jumps.
   * @param output The jumping step's output, also the target's input.
   */
  constructor(goto: T, output: O) {
    this.goto = goto;
    this.output = output;
  }
}

/** What a local step returns to end its run cancelled on purpose, such as a card that needs no work, with the problem that says why; the step's writes commit and no later step runs. */
export class Cancel {
  readonly reason: Problem;

  /**
   * Names why the run ends.
   * @param reason The problem a person reads on the cancelled run.
   */
  constructor(reason: Problem) {
    this.reason = reason;
  }
}

/**
 * Tells a local step's cancel from its plain output or jump.
 * @param value What the step returned.
 * @returns True for a Cancel.
 */
export function isCancel(value: unknown): value is Cancel {
  return value instanceof Cancel;
}

/**
 * Tells a local step's jump from its plain output.
 * @param value What the step returned.
 * @returns True for a Jump.
 */
export function isJump(value: unknown): value is Jump<string, unknown> {
  return value instanceof Jump;
}

/** A step that runs inside the outcome commit, with no outside I/O; hidden in the UI unless shown. A step at or before it as a jump target starts a new iteration there; one after it skips the steps between. */
export interface LocalStep<I, O, T extends string = never> extends StepBase<I, O> {
  readonly kind: 'local';
  readonly show?: true;
  readonly jumps?: readonly T[];
  run(context: LocalContext, input: I): Promise<Result<O | Jump<T, O> | Cancel, CallFailure>>;
}

interface RemoteBase<I, O> extends StepBase<I, O> {
  readonly kind: 'remote';
  readonly display?: 'tool' | 'commit';
  readonly retry: RetryPolicy;
  target(input: I): string;
  call(
    context: StepContext,
    input: I,
    key: CallKey,
    signal: AbortSignal,
  ): Promise<Result<O, CallFailure>>;
}

/** A remote step whose target dedupes on the call key. */
export interface IdempotentStep<I, O> extends RemoteBase<I, O> {
  readonly delivery: 'idempotent';
  /** How long one call may run, for work such as project checks that takes minutes; without it a call gets a short call's limit. */
  readonly runSeconds?: number;
}

/** A remote step whose target can say whether the effect for a call key happened. */
export interface LookupStep<I, O> extends RemoteBase<I, O> {
  readonly delivery: 'lookup';
  lookup(
    context: StepContext,
    key: CallKey,
    signal: AbortSignal,
  ): Promise<Result<O | 'absent', CallFailure>>;
  /** How long one call may run, for work such as a push of many commits that takes minutes; a call cut at its limit is looked up before it is sent again, so a late effect is found, never made twice. */
  readonly runSeconds?: number;
}

/** One call to an outside system; it must say how a crash is resolved, or it does not compile. */
export type RemoteStep<I, O> = IdempotentStep<I, O> | LookupStep<I, O>;

/** A step run by an agent through the runtime port. */
export interface AgentStep<I, O> extends StepBase<I, O> {
  readonly kind: 'agent';
  readonly agent: string;
  readonly retry: RetryPolicy;
  task(input: I): AgentTask;
}

/** A step that waits for a person, a signal or a time; only a person wait may have no limit, and the run's deadline does not end it. */
export interface WaitStep<I, O> extends StepBase<I, O> {
  readonly kind: 'wait';
  readonly on: 'person' | 'signal' | 'time';
  readonly signal?: string;
  readonly timeoutSeconds: number | null;
  /** The wait keeps its own limit past the run's deadline, which moves to the wait's end: for a wait on an outside party, such as a person merging a pull request, while the run spends nothing. A wait with no limit is unchanged. */
  readonly outlivesDeadline?: boolean;
  /** A person wait with a limit that closes when the limit passes unanswered: the step ends with no answer, so the step after it gets null and goes on, in place of failing the run. A wait with no limit, and any other wait, is unchanged. */
  readonly closes?: boolean;
  /** For a signal or person wait, never a time wait, whose own limit stops the deadline clock: the latest the wait may end, read from its input, so a run that enters the wait again, as after a word that changes nothing, keeps the end it was first given: the wait ends at the earlier of this and its own limit. A wait whose input names none, or with no limit, is unchanged. */
  endsBy?(input: I): Date | undefined;
  /** A person wait a deploy closes: when a release adopts a run that waits in it, the wait ends at once with no answer, as a wait that closes at its limit does, so the step after it gets null and decides by itself; a run that comes to it afterwards waits as usual until the next release that adopts it. */
  readonly closesOnAdoption?: boolean;
}

/** Any step kind. */
export type Step<I, O> =
  | LocalStep<I, O, string>
  | RemoteStep<I, O>
  | AgentStep<I, O>
  | WaitStep<I, O>;

/** What starts a workflow besides a feed or a retry: a team member's comment on a ready run's pull request or card (`revise`), or a question for Edgar (`answer`). */
export type WorkflowTrigger = 'revise' | 'answer';

/** A checked workflow with the triggers that start it, whether a comment may revise its runs, and the fingerprint that pins runs to its shape; the triggers and `revisable` are not part of the shape. */
export interface Workflow {
  readonly name: string;
  readonly steps: readonly Step<unknown, unknown>[];
  readonly triggers: readonly WorkflowTrigger[];
  readonly revisable: boolean;
  readonly fingerprint: string;
}

const workflowName = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const stepName = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * Types a local step so its input and output are inferred from its schemas.
 * @param step The step.
 * @returns The same step.
 */
export function defineLocalStep<I, O, T extends string = never>(
  step: LocalStep<I, O, T>,
): LocalStep<I, O, T> {
  return step;
}

/**
 * Types a remote step so its input and output are inferred; one without a delivery does not compile.
 * @param step The step.
 * @returns The same step.
 */
export function defineRemoteStep<I, O>(step: RemoteStep<I, O>): RemoteStep<I, O> {
  return step;
}

/**
 * Types an agent step so its input and output are inferred from its schemas.
 * @param step The step.
 * @returns The same step.
 */
export function defineAgentStep<I, O>(step: AgentStep<I, O>): AgentStep<I, O> {
  return step;
}

/**
 * The signal name a wait step waits for: its own signal or its name, none for a time wait.
 * @param step The wait step.
 * @returns The signal name, or null for a time wait.
 */
export function waitSignal(step: WaitStep<unknown, unknown>): string | null {
  return step.on === 'time' ? null : (step.signal ?? step.name);
}

/**
 * Types a wait step so its input and output are inferred from its schemas.
 * @param step The step.
 * @returns The same step.
 */
export function defineWaitStep<I, O>(step: WaitStep<I, O>): WaitStep<I, O> {
  return step;
}

/**
 * Hex sha256 of a text.
 * @param text The text to hash.
 * @returns 64 lowercase hex characters.
 */
function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * Builds the call key of a remote step from trusted lineage, the same on every attempt of one iteration.
 * @param runId The run.
 * @param step The step name, or `<name>/<n>` for a fan-out child, and its iteration.
 * @param target The outside object the call acts on.
 * @returns The hex sha256 of "edgar/1/<run>/<step>/<target>", with "@<iteration>" after the step from the second iteration on.
 */
export function deriveCallKey(
  runId: RunId,
  step: { readonly name: string; readonly iteration: number },
  target: string,
): CallKey {
  const name = step.iteration === 0 ? step.name : `${step.name}@${step.iteration}`;
  return callKey.parse(sha256(`edgar/1/${runId}/${name}/${target}`));
}

/**
 * Hashes a workflow's shape: each step's stage, name and kind, in order, and its jump targets when it has any.
 * @param steps The ordered steps.
 * @returns The hex sha256 fingerprint.
 */
export function workflowFingerprint(steps: readonly Step<unknown, unknown>[]): string {
  return sha256(
    JSON.stringify(
      steps.map((step) =>
        step.kind === 'local' && step.jumps !== undefined
          ? [step.stage, step.name, step.kind, step.jumps]
          : [step.stage, step.name, step.kind],
      ),
    ),
  );
}

/**
 * Tells whether a retry policy is whole, positive and in order.
 * @param policy The policy.
 * @returns True for 1 to 10 attempts and whole seconds with the cap at or above the base.
 */
function isRetryPolicy(policy: RetryPolicy): boolean {
  return (
    Number.isInteger(policy.attempts) &&
    policy.attempts >= 1 &&
    policy.attempts <= 10 &&
    Number.isInteger(policy.baseSeconds) &&
    policy.baseSeconds >= 1 &&
    Number.isInteger(policy.capSeconds) &&
    policy.capSeconds >= policy.baseSeconds
  );
}

/**
 * Checks one step's name, stage, retry policy and timeout.
 * @param workflow The workflow name, for the problem.
 * @param step The step.
 * @param stage The stage of the step before it.
 * @returns Nothing, or the first problem.
 */
function checkStep(
  workflow: string,
  step: Step<unknown, unknown>,
  stage: number,
): Result<void, Problem> {
  const names = { workflow, step: step.name };
  if (!stepName.test(step.name))
    return err(problem(errors, 'error_workflow_step_name_invalid', names));
  if (!Number.isInteger(step.stage) || step.stage < stage) {
    return err(problem(errors, 'error_workflow_stage_invalid', { ...names, stage: step.stage }));
  }
  if ((step.kind === 'remote' || step.kind === 'agent') && !isRetryPolicy(step.retry)) {
    return err(problem(errors, 'error_workflow_retry_invalid', names));
  }
  if (step.kind === 'wait' && !isTimeout(step)) {
    return err(problem(errors, 'error_workflow_timeout_invalid', names));
  }
  return ok(undefined);
}

/**
 * Tells whether a wait's limit is whole seconds above zero, or none for a person wait.
 * @param step The wait step.
 * @returns True for a positive whole timeout, or null on a person wait.
 */
function isTimeout(step: WaitStep<unknown, unknown>): boolean {
  if (step.timeoutSeconds === null) return step.on === 'person';
  return Number.isInteger(step.timeoutSeconds) && step.timeoutSeconds > 0;
}

/**
 * Finds the first jump target that names no step of the workflow.
 * @param workflow The workflow name, for the problem.
 * @param steps The ordered steps.
 * @returns Nothing, or error_workflow_jump_unknown.
 */
function checkJumps(
  workflow: string,
  steps: readonly Step<unknown, unknown>[],
): Result<void, Problem> {
  const names = new Set(steps.map((step) => step.name));
  for (const step of steps) {
    const unknown =
      step.kind === 'local' ? step.jumps?.find((goto) => !names.has(goto)) : undefined;
    if (unknown !== undefined)
      return err(
        problem(errors, 'error_workflow_jump_unknown', {
          workflow,
          step: step.name,
          goto: unknown,
        }),
      );
  }
  return ok(undefined);
}

/**
 * Checks a workflow once at startup, so a bad definition is refused before any run starts.
 * @param definition The stable workflow name, its ordered steps, the triggers that start it, none by default, and whether a comment may revise its runs, true by default.
 * @returns The frozen workflow with its fingerprint, or the first problem.
 */
export function defineWorkflow(definition: {
  readonly name: string;
  readonly steps: readonly Step<unknown, unknown>[];
  readonly triggers?: readonly WorkflowTrigger[];
  readonly revisable?: boolean;
}): Result<Workflow, Problem> {
  const { name, steps } = definition;
  if (!workflowName.test(name))
    return err(problem(errors, 'error_workflow_name_invalid', { workflow: name }));
  if (steps.length === 0)
    return err(problem(errors, 'error_workflow_steps_empty', { workflow: name }));
  const seen = new Set<string>();
  let stage = 0;
  for (const step of steps) {
    const checked = checkStep(name, step, stage);
    if (!checked.ok) return checked;
    if (seen.has(step.name))
      return err(
        problem(errors, 'error_workflow_step_duplicate', { workflow: name, step: step.name }),
      );
    seen.add(step.name);
    stage = step.stage;
  }
  const jumps = checkJumps(name, steps);
  if (!jumps.ok) return jumps;
  return ok(
    Object.freeze({
      name,
      steps: Object.freeze([...steps]),
      triggers: Object.freeze([...new Set(definition.triggers ?? [])]),
      revisable: definition.revisable ?? true,
      fingerprint: workflowFingerprint(steps),
    }),
  );
}

/**
 * Checks that no two workflows a worker runs claim the same trigger, so a comment always starts one known workflow.
 * @param workflows The workflows the worker runs.
 * @returns Nothing, or error_workflow_trigger_conflict naming the trigger and both workflows.
 */
export function checkTriggers(workflows: readonly Workflow[]): Result<void, Problem> {
  const owners = new Map<WorkflowTrigger, string>();
  for (const workflow of workflows)
    for (const trigger of workflow.triggers) {
      const owner = owners.get(trigger);
      if (owner !== undefined)
        return err(
          problem(errors, 'error_workflow_trigger_conflict', {
            trigger,
            first: owner,
            second: workflow.name,
          }),
        );
      owners.set(trigger, workflow.name);
    }
  return ok(undefined);
}
