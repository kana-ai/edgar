import { expect } from 'bun:test';
import {
  microUsd,
  ok,
  projectId,
  stepId,
  workerId,
  type ProjectId,
  type RunId,
  type StepId,
  type WorkerId,
} from '@edgar/core';
import { jsonb, transaction, type Database, type StepsTable } from '@edgar/database';
import { sql, type Insertable, type RawBuilder } from 'kysely';
import type { RunStatus } from '../src/machine/run';
import { commit } from '../src/store/guard';
import type { Fence } from '../src/store/leases';
import { z } from 'zod';
import { claimRuns, type ClaimedRun } from '../src/store/claim';
import { replaySettings } from '../src/store/replay';
import { returnRun } from '../src/store/returns';
import { createRun } from '../src/store/runs';
import { defineLocalStep, defineWorkflow, type Workflow } from '../src/steps/define';

/** The release every test writes as. */
export const release = 'test-release';

const workflow = defineWorkflow({
  name: 'test.flow',
  steps: [
    defineLocalStep({
      name: 'prepare',
      stage: 0,
      kind: 'local',
      input: z.unknown(),
      output: z.unknown(),
      run: async () => ok(null),
    }),
  ],
});

/**
 * The workflow test runs are created with.
 * @returns The checked test workflow.
 */
export function testWorkflow(): Workflow {
  if (!workflow.ok) throw new Error('the test workflow is invalid');
  return workflow.value;
}

/**
 * Inserts a project with a unique slug.
 * @param database The test database.
 * @returns The project id.
 */
export async function seedProject(database: Database): Promise<ProjectId> {
  const slug = `project-${crypto.randomUUID().slice(0, 8)}`;
  const row = await database
    .insertInto('projects')
    .values({ slug, name: slug, path: `projects/${slug}`, config_digest: 'digest' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return projectId.parse(row.id);
}

/**
 * Inserts a worker row.
 * @param database The test database.
 * @returns The worker id.
 */
export async function seedWorker(database: Database): Promise<WorkerId> {
  const row = await database
    .insertInto('workers')
    .values({ release, pid: 1, slots: 4 })
    .returning('id')
    .executeTakeFirstOrThrow();
  return workerId.parse(row.id);
}

/**
 * Creates a pending run of the test workflow.
 * @param database The test database.
 * @param project The project.
 * @param triggerKey The trigger key, unique per project unless the test wants a repeat.
 * @returns The run id.
 */
export async function seedRun(
  database: Database,
  project: ProjectId,
  triggerKey: string = crypto.randomUUID(),
): Promise<RunId> {
  const created = await transaction(database, async (open) =>
    ok(
      await createRun(open, {
        projectId: project,
        workflow: testWorkflow(),
        release,
        triggerKey,
        title: 'Test run',
        ticket: null,
        requestedBy: null,
        budget: microUsd.parse(1_000_000),
        deadline: new Date(Date.now() + 3_600_000),
        settings: { budget: 1 },
        input: { ticket: triggerKey },
        actor: { kind: 'engine', id: 'test' },
      }),
    ),
  );
  if (!created.ok) throw new Error('seeding a run failed', { cause: created.error });
  return created.value.runId;
}

/**
 * Marks a run a replay of another, as the replay action stores the mark in its frozen settings.
 * @param database The test database.
 * @param run The run that replays.
 * @param of The run it replays.
 * @returns Once the run is marked.
 */
export async function markReplay(database: Database, run: RunId, of: RunId): Promise<void> {
  await database
    .updateTable('runs')
    .set({ settings: jsonb(replaySettings({ budget: 1 }, of)) })
    .where('id', '=', run)
    .execute();
}

/**
 * Moves an unfinished run to a state by raw writes along the legal path pending, claimed, running, then the state, with the columns each state needs.
 * @param database The test database.
 * @param run The unfinished run.
 * @param status The state to leave it in.
 * @returns Once the run is in the state.
 */
export async function placeRun(database: Database, run: RunId, status: RunStatus): Promise<void> {
  const row = await database
    .selectFrom('runs')
    .select('status')
    .where('id', '=', run)
    .executeTakeFirstOrThrow();
  if (row.status === status) return;
  const start: readonly RunStatus[] = ['pending', 'claimed', 'running'];
  const at = start.indexOf(status);
  const back: readonly RunStatus[] = row.status === 'pending' ? [] : ['pending'];
  const forward: readonly RunStatus[] =
    at === -1 ? [...start.slice(1), status] : start.slice(1, at + 1);
  for (const each of [...back, ...forward]) {
    const finished = each === 'succeeded' || each === 'failed' || each === 'cancelled';
    await database
      .updateTable('runs')
      .set({
        status: each,
        waiting_on: each === 'waiting' ? 'person' : null,
        park_reason: each === 'parked' ? 'crash_budget' : null,
        failure: each === 'failed' ? jsonb({ code: 'error_test_failed' }) : null,
        finished_at: finished ? new Date() : null,
      })
      .where('id', '=', run)
      .execute();
  }
}

/**
 * Claims every ready run of the test workflow for a worker.
 * @param database The test database.
 * @param worker The claiming worker.
 * @param free How many runs it may claim.
 * @returns The claimed runs.
 */
async function claim(
  database: Database,
  worker: WorkerId,
  free: number = 10,
): Promise<readonly ClaimedRun[]> {
  const claimed = await transaction(database, async (open) =>
    ok(
      await claimRuns(open, {
        workerId: worker,
        free,
        after: null,
        workflows: [testWorkflow()],
        release,
      }),
    ),
  );
  if (!claimed.ok) throw new Error('claiming failed', { cause: claimed.error });
  return claimed.value;
}

/**
 * Starts a claimed run as its holder.
 * @param database The test database.
 * @param fence The holder's fence.
 * @returns Once the run is running.
 */
export async function startRun(database: Database, fence: Fence): Promise<void> {
  const started = await transaction(database, (open) =>
    commit(open, {
      runId: fence.runId,
      actor: { kind: 'holder', fence },
      release,
      run: { from: 'claimed', to: 'running' },
      event: { type: 'run_started', data: {} },
    }),
  );
  if (!started.ok) throw new Error('starting the run failed', { cause: started.error });
}

/**
 * Inserts a step row for a run.
 * @param database The test database.
 * @param values The step columns beyond the run.
 * @returns The step id.
 */
export async function seedStep(
  database: Database,
  values: Omit<Insertable<StepsTable>, 'seq' | 'stage' | 'display' | 'max_attempts'> &
    Partial<Pick<Insertable<StepsTable>, 'seq' | 'max_attempts'>>,
): Promise<StepId> {
  const row = await database
    .insertInto('steps')
    .values({ seq: 0, stage: 0, display: 'tool', max_attempts: 3, ...values })
    .returning('id')
    .executeTakeFirstOrThrow();
  return stepId.parse(row.id);
}

/**
 * Claims one seeded run, holding back every other pending run so only it is ready.
 * @param database The test database.
 * @param run The run to claim.
 * @returns The holder's fence.
 */
export async function claimRun(database: Database, run: RunId): Promise<Fence> {
  await database
    .updateTable('runs')
    .set({ ready_at: sql<Date>`now() + interval '1 day'` })
    .where('status', '=', 'pending')
    .where('id', '<>', run)
    .execute();
  const [claimed] = await claim(database, await seedWorker(database), 1);
  if (claimed?.fence.runId !== run) throw new Error('the seeded run was not the one claimed');
  return claimed.fence;
}

/**
 * Seeds a run, claims it and starts it.
 * @param database The test database.
 * @returns The holder's fence.
 */
export async function runningRun(database: Database): Promise<Fence> {
  const fence = await claimRun(database, await seedRun(database, await seedProject(database)));
  await startRun(database, fence);
  return fence;
}

/**
 * Records one model request's spend at a time, on a run of its own that is held back a day so no claim takes it.
 * @param database The test database.
 * @param cost The micro-dollars spent.
 * @param at When it was recorded.
 * @returns Once recorded.
 */
export async function seedSpend(
  database: Database,
  cost: number,
  at: RawBuilder<Date>,
): Promise<void> {
  const project = await seedProject(database);
  const run = await seedRun(database, project);
  await database
    .updateTable('runs')
    .set({ ready_at: sql<Date>`now() + interval '1 day'` })
    .where('id', '=', run)
    .execute();
  const step = await seedStep(database, { run_id: run, name: 'implement', kind: 'agent' });
  const session = await database
    .insertInto('sessions')
    .values({
      run_id: run,
      step_id: step,
      runtime: 'edgar',
      model: 'test-model',
      prefix_sha256: Buffer.alloc(32),
      definition_sha256: Buffer.alloc(32),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await database
    .insertInto('usage')
    .values({
      session_id: session.id,
      request_key: crypto.randomUUID(),
      run_id: run,
      project_id: project,
      model: 'test-model',
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      price_id: sql<string>`(SELECT id FROM prices ORDER BY id LIMIT 1)`,
      cost_micro_usd: cost,
      complete: true,
      recorded_at: at,
    })
    .execute();
}

/**
 * Puts a run on a card in a tracker, with a notice already posted to a thread, so its ending has a card and a thread to tell.
 * @param database The test database.
 * @param run The run.
 * @returns Once the run has a card and a thread.
 */
export async function seedCardThread(database: Database, run: RunId): Promise<void> {
  await database
    .updateTable('runs')
    .set({ ticket: 'ENG-412', settings: jsonb({ tracker: 'linear' }) })
    .where('id', '=', run)
    .execute();
  await database
    .insertInto('outbox')
    .values({
      subscriber: 'notifier',
      run_id: run,
      dedupe_key: `${run}:question`,
      payload: jsonb({}),
      max_attempts: 5,
      status: 'delivered',
      delivered_at: new Date(),
      thread: 'C0123456789:1700000000.000100',
    })
    .execute();
}

/**
 * Parks a run at a new open step and sends it back to its first stage, as a member does.
 * @param database The test database.
 * @param run The run.
 * @returns Once sent back; the run is left in the state it had before.
 */
export async function sendBack(database: Database, run: RunId): Promise<void> {
  const before = await database
    .selectFrom('runs')
    .select('status')
    .where('id', '=', run)
    .executeTakeFirstOrThrow();
  const steps = await database.selectFrom('steps').select('id').where('run_id', '=', run).execute();
  const seq = steps.length;
  await seedStep(database, { run_id: run, name: `stage-${seq}`, kind: 'local', seq });
  await placeRun(database, run, 'parked');
  const returned = await transaction(database, (open) =>
    returnRun(open, { runId: run, toStage: 0, by: 'member-1', release }),
  );
  if (!returned.ok) throw new Error('the return was refused', { cause: returned.error });
  await placeRun(database, run, before.status);
}

/** What a run told about how it ended: the version of each comment owed in its ended slot, and each ended update queued for its thread. */
export interface Told {
  readonly comments: readonly number[];
  readonly notices: readonly unknown[];
}

/**
 * Reads what a run told about how it ended.
 * @param database The test database.
 * @param run The run.
 * @returns The owed comments and the queued updates.
 */
export async function toldOf(database: Database, run: RunId): Promise<Told> {
  const comments = await database
    .selectFrom('owed_writes')
    .select('version')
    .where('run_id', '=', run)
    .where('slot', '=', `comment:ended:${run}`)
    .execute();
  const notices = await database
    .selectFrom('outbox')
    .select('payload')
    .where('run_id', '=', run)
    .where('dedupe_key', 'like', `${run}:ended%`)
    .orderBy('id')
    .execute();
  return {
    comments: comments.map((row) => row.version),
    notices: notices.map((row) => row.payload),
  };
}

/**
 * Stores a member who can answer.
 * @param database The test database.
 * @returns The member's email.
 */
export async function seedAnswerer(database: Database): Promise<string> {
  const email = `${crypto.randomUUID()}@example.com`;
  await database
    .insertInto('members')
    .values({ identity: `test:${email}`, email, display_name: 'Jane Doe' })
    .execute();
  return email;
}

/**
 * Reads the answers a run's thread was told about.
 * @param database The test database.
 * @param run The run.
 * @returns Each update's own key and what it says, oldest first.
 */
export async function answersTold(
  database: Database,
  run: RunId,
): Promise<readonly { readonly dedupe_key: string; readonly payload: unknown }[]> {
  return database
    .selectFrom('outbox')
    .select(['dedupe_key', 'payload'])
    .where('run_id', '=', run)
    .where('dedupe_key', 'like', '%:answered:%')
    .orderBy('created_at')
    .execute();
}

/** Matches any text, for the sentence and link name an ending carries. */
const someText: unknown = expect.any(String);

/**
 * The update a run's thread is queued when the run ends, with any sentence, link name and brief; a cancel's update carries none of them.
 * @param run The run.
 * @param outcome How it ended.
 * @returns The queued notice, as stored.
 */
export function endedNotice(run: RunId, outcome: 'failed' | 'timed_out' | 'cancelled'): unknown {
  return {
    kind: 'question_update',
    question: `${run}:question`,
    update:
      outcome === 'cancelled'
        ? { kind: 'ended', outcome }
        : { kind: 'ended', outcome, said: someText, link: someText, brief: someText },
  };
}
