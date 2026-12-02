import { epoch, err, ok, problem, type Problem, type Result, type RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { endedComment } from '../delivery/endings';
import { errors } from '../error';
import { notifyWake, rearmed } from '../scheduler/wake';
import { unfinishedStep } from './cancel';
import { commit, type Intent } from './guard';

/** A person's request to send a stopped run back to an earlier stage. */
export interface ReturnRequest {
  readonly runId: RunId;
  readonly toStage: number;
  readonly by: string;
  readonly release: string;
}

/** A run that may go back: parked, or waiting on a person, with its epoch, open step and target step. */
interface Returnable {
  readonly status: 'parked' | 'waiting';
  readonly epoch: number;
  readonly step: NonNullable<Awaited<ReturnType<typeof unfinishedStep>>>;
  readonly target: string;
}

/**
 * Locks the run and finds what a return needs.
 * @param transaction The caller's transaction.
 * @param request The return.
 * @returns The run's facts, or the refusal.
 */
async function returnable(
  transaction: DatabaseTransaction,
  request: ReturnRequest,
): Promise<Result<Returnable, Problem>> {
  const { runId, toStage } = request;
  const run = await transaction
    .selectFrom('runs')
    .select(['status', 'epoch', 'waiting_on'])
    .where('id', '=', runId)
    .forUpdate()
    .executeTakeFirst();
  if (run === undefined) return err(problem(errors, 'error_run_not_found', { run: runId }));
  const status = run.status;
  if (status !== 'parked' && !(status === 'waiting' && run.waiting_on === 'person'))
    return err(problem(errors, 'error_run_not_parked', { run: runId, status }));
  const target = await transaction
    .selectFrom('steps')
    .select('name')
    .where('run_id', '=', runId)
    .where('stage', '=', toStage)
    .orderBy('seq')
    .executeTakeFirst();
  if (target === undefined)
    return err(problem(errors, 'error_run_stage_unreached', { run: runId, stage: toStage + 1 }));
  const step = await unfinishedStep(transaction, runId);
  if (step === undefined) return err(problem(errors, 'error_run_step_closed', { run: runId }));
  return ok({ status, epoch: run.epoch, step, target: target.name });
}

/**
 * Sends a run that waits for a person, parked or asking, back to the first step it ran in a stage: its open step is cancelled with a jump to that step, and the run goes back to the queue, where the next iteration starts there with the input the step had last. Nothing ships or fails on the way, and an asking run gets its deadline window again, as an answer would give it. The journal keeps the version its card's ending comment had, so what the run tells next is told anew.
 * @param transaction The caller's transaction.
 * @param request The run, the zero-based stage, who asks (a member id or local) and the release writing.
 * @returns Nothing, or error_run_not_found, error_run_not_parked, error_run_stage_unreached, error_run_step_closed or the commit's refusal.
 */
export async function returnRun(
  transaction: DatabaseTransaction,
  request: ReturnRequest,
): Promise<Result<void, Problem>> {
  const found = await returnable(transaction, request);
  if (!found.ok) return found;
  const { status, step, target } = found.value;
  const comment = await endedComment(transaction, request.runId);
  const ready = { ready_at: sql<Date>`now()` };
  const base: Omit<Intent<'parked'>, 'run'> = {
    runId: request.runId,
    actor: { kind: 'member', id: request.by, epoch: epoch.parse(found.value.epoch) },
    release: request.release,
    step: { ...step, to: 'cancelled', set: { jump_to: target } },
    event: {
      type: 'run_resumed',
      data: {
        by: request.by,
        stage: request.toStage + 1,
        step: target,
        told: comment?.version ?? 0,
      },
    },
  };
  const parked = { park_reason: null, internal_retries: 0, ...ready };
  const asking = { waiting_on: null, wait_signal: null, wake_at: null, ...ready, ...rearmed };
  const moved =
    status === 'parked'
      ? await commit(transaction, { ...base, run: { from: 'parked', to: 'pending', set: parked } })
      : await commit(transaction, {
          ...base,
          run: { from: 'waiting', to: 'pending', set: asking },
        });
  if (!moved.ok) return moved;
  await notifyWake(transaction);
  return ok(undefined);
}
