import {
  err,
  microUsd,
  ok,
  projectId,
  type CallFailure,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import { transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { z } from 'zod';
import { defaultRetryPolicy } from '../budget/budget';
import { enqueue } from '../delivery/outbox';
import { notifyWake, pause } from '../scheduler/wake';
import {
  defineLocalStep,
  defineRemoteStep,
  defineWaitStep,
  defineWorkflow,
  type Workflow,
} from '../steps/define';
import { callCapSeconds, callMarginSeconds } from '../store/leases';
import { createRun } from '../store/runs';

/** The outbox subscriber the demo's marker rows are written to; one row per call key is the demo's outside effect. */
export const demoSubscriber = 'edgar.demo.marker';

/** The demo's hold stays below this many seconds, so its call ends well inside the call limit. */
export const demoHoldLimitSeconds = callCapSeconds - callMarginSeconds;

const demoInput = z.object({ holdSeconds: z.number().int().min(0).lt(demoHoldLimitSeconds) });
const marked = z.object({ marker: z.string() });

/**
 * Turns a database failure into the call failure a remote step returns.
 * @param failure The database failure.
 * @returns The call failure.
 */
function callFailure(failure: DatabaseFailure): CallFailure {
  return { kind: failure.kind, retry: failure.retry, progress: failure.progress };
}

/**
 * Writes the demo's marker row once per call key, then holds the step open so a crash can land between the effect and its settle.
 * @param database The typed database.
 * @param run The run.
 * @param key The step's call key.
 * @param holdSeconds How long to hold after the effect.
 * @param signal Ends the hold early.
 * @returns The marker, or the failure.
 */
async function mark(
  database: Database,
  run: RunId,
  key: string,
  holdSeconds: number,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof marked>, CallFailure>> {
  const written = await transaction(database, async (open) => {
    await enqueue(open, {
      subscriber: demoSubscriber,
      runId: run,
      dedupeKey: key,
      payload: { run },
      maxAttempts: 1,
    });
    return ok(undefined);
  });
  if (!written.ok) return err(callFailure(written.error));
  await pause(holdSeconds * 1000, signal);
  return ok({ marker: key });
}

/**
 * The built-in demo workflow: a local step, a remote step whose effect is one marker row per call key, and a short time wait.
 * @param database The typed database the remote step writes its marker to.
 * @returns The checked workflow.
 */
export function demoWorkflow(database: Database): Workflow {
  const workflow = defineWorkflow({
    name: 'edgar.demo',
    steps: [
      defineLocalStep({
        name: 'prepare',
        stage: 0,
        kind: 'local',
        show: true,
        input: demoInput,
        output: demoInput,
        run: async (_context, input) => ok(input),
      }),
      defineRemoteStep({
        name: 'mark',
        stage: 0,
        kind: 'remote',
        delivery: 'idempotent',
        retry: defaultRetryPolicy,
        input: demoInput,
        output: marked,
        target: () => 'marker',
        call: async (context, input, key, signal) =>
          mark(database, context.runId, key, input.holdSeconds, signal),
      }),
      defineWaitStep({
        name: 'pause',
        stage: 0,
        kind: 'wait',
        on: 'time',
        timeoutSeconds: 2,
        input: marked,
        output: z.unknown(),
      }),
    ],
  });
  if (!workflow.ok) throw new Error(`the demo workflow is invalid: ${workflow.error.code}`);
  return workflow.value;
}

/**
 * Starts a demo run in the built-in demo project and wakes the engine.
 * @param database The typed database.
 * @param options How long the remote step holds after its effect, and the release starting it.
 * @returns The new run's id, or the database failure.
 */
export async function startDemo(
  database: Database,
  options: { readonly holdSeconds: number; readonly release: string },
): Promise<Result<RunId, DatabaseFailure | Problem>> {
  return transaction(database, async (open) => {
    await open
      .insertInto('projects')
      .values({ slug: 'demo', name: 'Demo', path: 'projects/demo', config_digest: 'built-in' })
      .onConflict((conflict) =>
        conflict.column('slug').where('archived_at', 'is', null).doNothing(),
      )
      .execute();
    const project = await open
      .selectFrom('projects')
      .select('id')
      .where('slug', '=', 'demo')
      .where('archived_at', 'is', null)
      .executeTakeFirstOrThrow();
    const created = await createRun(open, {
      projectId: projectId.parse(project.id),
      workflow: demoWorkflow(database),
      release: options.release,
      triggerKey: crypto.randomUUID(),
      title: 'Demo run',
      ticket: null,
      requestedBy: null,
      budget: microUsd.parse(1_000_000),
      deadline: new Date(Date.now() + 3_600_000),
      settings: {},
      input: { holdSeconds: options.holdSeconds },
      actor: { kind: 'engine', id: 'cli' },
    });
    await notifyWake(open);
    return ok(created.runId);
  });
}
