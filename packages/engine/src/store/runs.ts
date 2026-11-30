import {
  epoch,
  runId,
  type Epoch,
  type MemberId,
  type MicroUsd,
  type Priority,
  type ProjectId,
  type RunId,
} from '@edgar/core';
import { jsonb, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';
import type { RunStatus } from '../machine/run';
import type { Workflow } from '../steps/define';
import { append, type JournalActor } from './guard';

/** Everything a run is created with; input and frozen settings are stored before it can be claimed; a retry names the run it retries and the zero-based stage it starts from, and a batch's first finding names when it may start; `priority` orders the claim, normal when left out, and a retry keeps the priority of the run it retries. */
export interface NewRun {
  readonly projectId: ProjectId;
  readonly workflow: Pick<Workflow, 'name' | 'fingerprint'>;
  readonly release: string;
  readonly triggerKey: string;
  readonly title: string;
  readonly ticket: string | null;
  readonly requestedBy: MemberId | null;
  readonly budget: MicroUsd;
  readonly deadline: Date;
  readonly settings: JsonValue;
  readonly input: JsonValue;
  readonly actor: JournalActor;
  readonly retry?: { readonly of: RunId; readonly fromStage: number };
  readonly readyAt?: Date;
  readonly priority?: Priority;
}

/** The stored rank of each priority; the claim takes the lowest rank first. */
const priorityRanks = { urgent: 0, high: 1, normal: 2, low: 3 } satisfies Record<Priority, number>;

/**
 * The priority a new run is stored with: its own, else the one of the run it retries, else none, so the column's normal applies.
 * @param run The new run.
 * @returns The rank or the read of the retried run's rank, or nothing.
 */
function priorityOf(run: NewRun): { readonly priority?: number | RawBuilder<number> } {
  if (run.priority !== undefined) return { priority: priorityRanks[run.priority] };
  if (run.retry === undefined) return {};
  return { priority: sql<number>`(SELECT p.priority FROM runs p WHERE p.id = ${run.retry.of})` };
}

/** The run a create produced or found; `created` is false for a repeat of the same trigger. */
export interface CreatedRun {
  readonly created: boolean;
  readonly runId: RunId;
  readonly status: RunStatus;
  readonly epoch: Epoch;
}

/**
 * Creates a run once per project and trigger key; a repeat returns the current run instead of a second one.
 * @param transaction The caller's transaction.
 * @param run The new run.
 * @returns The run, and whether this call created it.
 */
export async function createRun(
  transaction: DatabaseTransaction,
  run: NewRun,
): Promise<CreatedRun> {
  const inserted = await transaction
    .insertInto('runs')
    .values({
      project_id: run.projectId,
      workflow: run.workflow.name,
      workflow_fingerprint: run.workflow.fingerprint,
      release: run.release,
      trigger_key: run.triggerKey,
      title: run.title,
      ticket: run.ticket,
      requested_by: run.requestedBy,
      budget_micro_usd: run.budget,
      deadline_at: run.deadline,
      settings: jsonb(run.settings),
      input: jsonb(run.input),
      retry_of: run.retry?.of ?? null,
      retry_from_stage: run.retry?.fromStage ?? null,
      ...(run.readyAt === undefined ? {} : { ready_at: run.readyAt }),
      ...priorityOf(run),
    })
    .onConflict((conflict) => conflict.columns(['project_id', 'trigger_key']).doNothing())
    .returning(['id', 'status', 'epoch'])
    .executeTakeFirst();
  if (inserted === undefined) return existing(transaction, run);
  const id = runId.parse(inserted.id);
  const journaled = await append(transaction, {
    runId: id,
    actor: run.actor,
    release: run.release,
    event: {
      type: 'run_created',
      data: { workflow: run.workflow.name, triggerKey: run.triggerKey },
    },
  });
  if (!journaled.ok) throw new Error(`run ${id} vanished inside the transaction that created it`);
  return { created: true, runId: id, status: inserted.status, epoch: epoch.parse(inserted.epoch) };
}

/**
 * Reads the run an earlier create made for the same trigger.
 * @param transaction The caller's transaction.
 * @param run The repeated create.
 * @returns The current run, marked not created.
 */
async function existing(transaction: DatabaseTransaction, run: NewRun): Promise<CreatedRun> {
  const found = await transaction
    .selectFrom('runs')
    .select(['id', 'status', 'epoch'])
    .where('project_id', '=', run.projectId)
    .where('trigger_key', '=', run.triggerKey)
    .executeTakeFirstOrThrow();
  return {
    created: false,
    runId: runId.parse(found.id),
    status: found.status,
    epoch: epoch.parse(found.epoch),
  };
}
