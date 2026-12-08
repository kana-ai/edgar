import type { CallFailure, CallKey, Result } from '@edgar/core';
import {
  type AgentStep,
  defaultRetryPolicy,
  defineAgentStep,
  defineLocalStep,
  defineRemoteStep,
  defineWaitStep,
  type Jump,
  type LocalContext,
  type LocalStep,
  type RemoteStep,
  type StepContext,
  type WaitStep,
} from '@edgar/engine';
import { z } from 'zod';
import { reasked } from './prompts';
import { type Reask, type StageSettings } from './state';
import { Reply } from './reply';

/** The minutes one turn of a stage may run when its project names none, as the configuration's default stage timeout. */
const defaultTimeoutMinutes = 240;

/**
 * Builds an agent step whose output is the model's last reply; a reply sent back to it gets its problems after the prompt, and the agent and timeout the project's `[stages]` name for it, as the run's first step kept them, run it in place of the step's own; a stage with no table when the run started keeps the default timeout, so a table added later does not move it.
 * @param name The step name.
 * @param stage The stage.
 * @param agent The agent.
 * @param input The input's schema.
 * @param prompt Builds the prompt from the input.
 * @param settingsKey The `[stages]` entry whose agent and timeout it runs with; the step's own name when left out.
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
  settingsKey: string = name,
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
      const settings = value.project?.stages[settingsKey];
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

/** How long one push of a change may take: a push sends every changed file and every commit of the change one request after another, so its time grows with the change, and a short call's limit cuts a large one before it lands. The forge moves the branch only from the head the push expects, so a push cut by a lost lease and sent again never lands twice. */
export const pushSeconds = 15 * 60;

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
 * Builds a wait for a person's answer with no limit.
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

/**
 * Builds a person wait a deploy closes: adopting a run that waits in it ends the wait with no answer, so the step after it gets null and goes on by the rules of the release that adopted it, which asks nobody at `plan-ask`, `blocked` or `park`, and at `hold` only for an approval.
 * shortcut: kept for runs waiting at the upgrade, remove once no unfinished run has one: then drop `plan-ask`, `blocked` and `park`, and make `hold` a plain person wait again.
 * @param name The step name.
 * @param stage The stage.
 * @param input The state the run waits with.
 * @param output A person's answer, which a run may still read.
 * @returns The wait step, whose output is the answer or null.
 */
export function closingWait<I, O>(
  name: string,
  stage: number,
  input: z.ZodType<I>,
  output: z.ZodType<O>,
): WaitStep<I, O | null> {
  return { ...personWait(name, stage, input, output.nullable()), closesOnAdoption: true };
}
