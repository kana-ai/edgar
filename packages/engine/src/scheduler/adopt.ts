import {
  epoch,
  err,
  ok,
  problem,
  runId,
  stepId,
  type Problem,
  type Result,
  type RunId,
  type StepId,
} from '@edgar/core';
import {
  read,
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';
import { tellEnded } from '../delivery/endings';
import type { RunPage } from '../delivery/notify';
import { errors } from '../error';
import type { StepKind, StepStatus } from '../machine/step';
import { rearmed, unwaited } from './wake';
import { waitSignal, type Workflow } from '../steps/define';
import { unfinishedStep } from '../store/cancel';
import { commit, failureJson, type Intent } from '../store/guard';

/** What adopting needs: the release writing, the workflows it runs, and how a failed run's card links its page. */
interface AdoptOptions<Workflows> {
  readonly release: string;
  readonly workflows: Workflows;
  readonly runPage?: RunPage | undefined;
}

/** A step row as the compatibility check reads it. */
export interface RecordedStep {
  readonly name: string;
  readonly stage: number;
  readonly kind: StepKind;
  readonly status: StepStatus;
  readonly jumpTo: string | null;
}

/** What a run recorded that the definition it moves to must still hold: its step rows, and what it waits on. */
export interface RecordedRun {
  readonly steps: readonly RecordedStep[];
  readonly waitingOn: 'person' | 'signal' | 'time' | null;
  readonly waitSignal: string | null;
}

/** What one adoption pass did. */
export interface AdoptTally {
  readonly adopted: number;
  readonly failed: number;
}

/** How many stale runs one read takes before the pass reads the next page. */
const page = 100;

/** The run states a deploy can strand; a claimed or running run is its holder's or the reaper's. */
const stranded = ['pending', 'waiting', 'parked'] as const;

/**
 * Tells whether a run recorded under an older definition can go on under this one: every step row names a step of it with the same kind and stage, every jump lands on a step of it, and a run waiting in a wait step still waits on the same thing.
 * @param workflow The definition this release runs.
 * @param run The run's step rows and wait.
 * @returns True when the run can be adopted.
 */
export function adoptable(workflow: Workflow, run: RecordedRun): boolean {
  const byName = new Map(workflow.steps.map((step) => [step.name, step]));
  return run.steps.every((row) => {
    const definition = byName.get(row.name);
    if (definition === undefined || definition.kind !== row.kind || definition.stage !== row.stage)
      return false;
    if (row.jumpTo !== null && !byName.has(row.jumpTo)) return false;
    if (row.status !== 'waiting' || run.waitingOn === null || definition.kind !== 'wait')
      return true;
    return definition.on === run.waitingOn && waitSignal(definition) === run.waitSignal;
  });
}

/**
 * Finds the step a run waits in when it is a person wait this definition closes when a deploy adopts the run.
 * @param workflow The definition this release runs.
 * @param steps The run's step rows.
 * @returns The waiting row's id, or undefined when adopting the run leaves its wait alone.
 */
function closing(workflow: Workflow, steps: readonly StoredStep[]): StepId | undefined {
  const waiting = steps.find((row) => row.status === 'waiting');
  const definition = workflow.steps.find((step) => step.name === waiting?.name);
  const closes =
    definition?.kind === 'wait' &&
    definition.on === 'person' &&
    definition.closesOnAdoption === true;
  return closes && waiting !== undefined ? stepId.parse(waiting.id) : undefined;
}

/** A stale run as the pause check reads it: its status, and the project and card it belongs to. */
interface HeldRun {
  readonly status: 'pending' | 'waiting' | 'parked';
  readonly project_id: string;
  readonly ticket: string | null;
}

/**
 * Tells whether a pause holds a run back from adoption: adopting it would close its wait and queue it again under a new epoch, which the pause does not hold back, so while new work is paused it keeps its old fingerprint and the first pass after the pause ends adopts it; a run of any card family the pause allows is not held, since the pause lets that card start.
 * @param open The run's transaction.
 * @param workflow The definition this release runs.
 * @param steps The run's step rows.
 * @param run The run's status, project and card.
 * @returns True when the run is left as it is for now.
 */
async function heldByPause(
  open: DatabaseTransaction,
  workflow: Workflow,
  steps: readonly StoredStep[],
  run: HeldRun,
): Promise<boolean> {
  if (run.status !== 'waiting' || closing(workflow, steps) === undefined) return false;
  const paused = await open
    .selectFrom('pauses')
    .select('id')
    .where('resumed_at', 'is', null)
    .where(
      sql<boolean>`NOT EXISTS (SELECT 1 FROM pause_allowances a WHERE a.pause_id = pauses.id AND a.project_id = ${run.project_id}::uuid AND a.ticket = ${run.ticket}::text)`,
    )
    .executeTakeFirst();
  return paused !== undefined;
}

/**
 * Tells whether an answer to the run's wait is already kept, so the wait must take it rather than close with none.
 * @param open The run's transaction.
 * @param id The run.
 * @param name The signal the run waits on.
 * @returns True when a kept signal of that name waits for the run.
 */
async function answerKept(
  open: DatabaseTransaction,
  id: RunId,
  name: string | null,
): Promise<boolean> {
  if (name === null) return false;
  const kept = await open
    .selectFrom('signals')
    .select('id')
    .where('run_id', '=', id)
    .where('name', '=', name)
    .where('status', '=', 'kept')
    .executeTakeFirst();
  return kept !== undefined;
}

/**
 * The writes that adopt a run: its new fingerprint, and for a run waiting in a person wait the definition closes on adoption, the run queued again, with the waiting step closed with no answer, or left waiting when a person's answer is already kept, so the wait takes it.
 * @param open The run's transaction.
 * @param id The run.
 * @param workflow The definition this release runs.
 * @param steps The run's step rows.
 * @param run The run's status and the signal it waits on.
 * @returns The run write, and the step write when the wait closes.
 */
async function adoption(
  open: DatabaseTransaction,
  id: RunId,
  workflow: Workflow,
  steps: readonly StoredStep[],
  run: { readonly status: 'pending' | 'waiting' | 'parked'; readonly signal: string | null },
): Promise<Pick<Intent<'pending' | 'waiting' | 'parked'>, 'run' | 'step'>> {
  const set = { workflow_fingerprint: workflow.fingerprint };
  const step = run.status === 'waiting' ? closing(workflow, steps) : undefined;
  if (step === undefined) return { run: { from: run.status, set } };
  const woken: Intent<'waiting'>['run'] = {
    from: 'waiting',
    to: 'pending',
    set: { ...set, ...unwaited, ...rearmed },
  };
  if (await answerKept(open, id, run.signal)) return { run: woken };
  return { run: woken, step: { id: step, from: 'waiting', to: 'succeeded' } };
}

/** A step row as adoption reads it: what the compatibility check reads, and its id. */
interface StoredStep extends RecordedStep {
  readonly id: string;
}

/**
 * Reads the step rows a run recorded, in run order.
 * @param open The run's transaction.
 * @param id The run.
 * @returns The rows as the compatibility check reads them.
 */
async function recordedSteps(open: DatabaseTransaction, id: RunId): Promise<readonly StoredStep[]> {
  const rows = await open
    .selectFrom('steps')
    .select(['id', 'name', 'stage', 'kind', 'status', 'jump_to'])
    .where('run_id', '=', id)
    .orderBy('seq')
    .execute();
  return rows.map((row) => ({ ...row, jumpTo: row.jump_to }));
}

/**
 * Reads and locks what adopting a run needs: its workflow and fingerprint, its state and epoch, what it waits on, and the project and card it belongs to.
 * @param open The run's own transaction.
 * @param id The run.
 * @returns The run's row, or undefined when it is gone.
 */
async function lockedRun(open: DatabaseTransaction, id: RunId) {
  return open
    .selectFrom('runs')
    .select([
      'workflow',
      'workflow_fingerprint',
      'status',
      'epoch',
      'waiting_on',
      'wait_signal',
      'project_id',
      'ticket',
    ])
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
}

/**
 * Adopts one stale run into the definition this release runs, or fails it with error_run_workflow_changed when its steps no longer fit; a run waiting in a person wait the definition closes on adoption goes back to the queue at once with that step done and no answer, under the new fingerprint, so only this release or a newer one takes it. While new work is paused, such a run is left as it is until the pause ends, since queuing it again would start work the pause holds back. The run's row lock serializes passes, and the epoch guard fences every write.
 * @param open The run's own transaction.
 * @param id The run.
 * @param options The release writing and the workflows it runs, by name.
 * @returns What happened to the run, or a refusal that rolls back.
 */
async function adoptOne(
  open: DatabaseTransaction,
  id: RunId,
  options: AdoptOptions<ReadonlyMap<string, Workflow>>,
): Promise<Result<'adopted' | 'failed' | 'skipped', Problem>> {
  const run = await lockedRun(open, id);
  const workflow = run === undefined ? undefined : options.workflows.get(run.workflow);
  if (run === undefined || workflow === undefined) return ok('skipped');
  const status = run.status;
  if (status !== 'pending' && status !== 'waiting' && status !== 'parked') return ok('skipped');
  if (workflow.fingerprint === run.workflow_fingerprint) return ok('skipped');
  const steps = await recordedSteps(open, id);
  const held = { status, project_id: run.project_id, ticket: run.ticket };
  if (await heldByPause(open, workflow, steps, held)) return ok('skipped');
  const actor = { kind: 'engine', id: 'adopter', epoch: epoch.parse(run.epoch) } as const;
  const fingerprints = { from: run.workflow_fingerprint, to: workflow.fingerprint };
  if (adoptable(workflow, { steps, waitingOn: run.waiting_on, waitSignal: run.wait_signal })) {
    const adopted = await commit(open, {
      runId: id,
      actor,
      release: options.release,
      event: { type: 'run_resumed', data: { adopted: fingerprints } },
      ...(await adoption(open, id, workflow, steps, { status, signal: run.wait_signal })),
    });
    return adopted.ok ? ok('adopted') : adopted;
  }
  const failure = failureJson(
    problem(errors, 'error_run_workflow_changed', { workflow: run.workflow }),
  );
  const step = await unfinishedStep(open, id);
  const failed = await commit(open, {
    runId: id,
    actor,
    release: options.release,
    run: {
      from: status,
      to: 'failed',
      set: { failure, park_reason: null, waiting_on: null, wait_signal: null, wake_at: null },
    },
    ...(step === undefined ? {} : { step: { ...step, to: 'cancelled' } }),
    event: { type: 'run_failed', data: failure },
  });
  if (!failed.ok) return failed;
  await tellEnded(open, id, 'changed', options.runPage);
  return ok('failed');
}

/**
 * Keeps the runs whose fingerprint this release or an older one set: the release that created the run, or the one that last adopted it. Releases are ordered by when their first worker started, so a worker never takes back a run a newer release created or adopted during a rolling update, and leaves a run of a release it has never seen alone; a newer release with no worker that is running and beat in the last 10 minutes is gone, as after a rollback, and its runs are adopted.
 * @param release This worker's release.
 * @returns The condition on `runs`.
 */
function setByThisOrOlder(release: string): RawBuilder<boolean> {
  return sql<boolean>`(
    WITH setter AS (
      SELECT coalesce(
        (SELECT e.release FROM step_events e
          WHERE e.run_id = runs.id AND e.type = 'run_resumed'
            AND e.data->'adopted'->>'to' = runs.workflow_fingerprint
          ORDER BY e.n DESC LIMIT 1),
        runs.release
      ) AS release
    )
    SELECT setter.release = ${release}
      OR (SELECT min(w.started_at) FROM workers w WHERE w.release = setter.release)
        < (SELECT min(w.started_at) FROM workers w WHERE w.release = ${release})
      OR (
        EXISTS (SELECT 1 FROM workers w WHERE w.release = setter.release)
        AND NOT EXISTS (
          SELECT 1 FROM workers w
          WHERE w.release = setter.release AND w.stopped_at IS NULL
            AND w.heartbeat_at > now() - interval '10 minutes'
        )
      )
    FROM setter
  )`;
}

/** The unfinished runs of one workflow that no loaded workflow has: how many, and the first few ids. */
export interface UnknownWorkflowRuns {
  readonly workflow: string;
  readonly count: number;
  readonly runs: readonly RunId[];
}

/**
 * Lists the pending, waiting and parked runs whose workflow none of the given ones has, by workflow: no worker that runs only those claims or adopts them, so they wait for a worker that may never come.
 * @param database The typed database.
 * @param names The names of every workflow a worker of this release runs.
 * @returns Each such workflow with its count and up to ten run ids, oldest first, or the database failure.
 */
export async function unknownWorkflowRuns(
  database: Database,
  names: readonly string[],
): Promise<Result<readonly UnknownWorkflowRuns[], DatabaseFailure>> {
  const rows = await read(database, (reader) =>
    reader
      .selectFrom('runs')
      .select([
        'workflow',
        sql<string>`count(*)`.as('count'),
        sql<string[]>`(array_agg(id ORDER BY id))[1:10]`.as('runs'),
      ])
      .where('status', 'in', stranded)
      .where(sql<boolean>`workflow <> ALL(${[...names]}::text[])`)
      .groupBy('workflow')
      .orderBy('workflow')
      .execute(),
  );
  if (!rows.ok) return rows;
  return ok(
    rows.value.map((row) => ({
      workflow: row.workflow,
      count: Number(row.count),
      runs: row.runs.map((id) => runId.parse(id)),
    })),
  );
}

/**
 * Finds runs a deploy stranded, pending, waiting or parked under a workflow this release runs but with a fingerprint this release or an older one set, and adopts each one into the current definition or fails it with a plain reason; safe to run from many workers at once, each run in its own transaction.
 * @param database The typed database.
 * @param options The release writing and the workflows it runs.
 * @returns How many runs were adopted and failed, or the database failure that stopped the pass.
 */
export async function adoptRuns(
  database: Database,
  options: AdoptOptions<readonly Workflow[]>,
): Promise<Result<AdoptTally, DatabaseFailure>> {
  const names = options.workflows.map((workflow) => workflow.name);
  const fingerprints = options.workflows.map((workflow) => workflow.fingerprint);
  const workflows = new Map(options.workflows.map((workflow) => [workflow.name, workflow]));
  const tally = { adopted: 0, failed: 0 };
  if (names.length === 0) return ok(tally);
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const from = after;
    const stale = await read(database, (reader) =>
      reader
        .selectFrom('runs')
        .select('id')
        .where('status', 'in', stranded)
        .where('workflow', 'in', names)
        .where(
          sql<boolean>`(workflow, workflow_fingerprint) NOT IN (SELECT * FROM unnest(${names}::text[], ${fingerprints}::text[]))`,
        )
        .where(setByThisOrOlder(options.release))
        .where('id', '>', from)
        .orderBy('id')
        .limit(page)
        .execute(),
    );
    if (!stale.ok) return stale;
    for (const row of stale.value) {
      const outcome = await transaction(database, (open) =>
        adoptOne(open, runId.parse(row.id), {
          release: options.release,
          workflows,
          runPage: options.runPage,
        }),
      );
      if (!outcome.ok && 'retry' in outcome.error) return err(outcome.error);
      tally.adopted += outcome.ok && outcome.value === 'adopted' ? 1 : 0;
      tally.failed += outcome.ok && outcome.value === 'failed' ? 1 : 0;
    }
    const last = stale.value.at(-1);
    if (last === undefined || stale.value.length < page) return ok(tally);
    after = last.id;
  }
}
