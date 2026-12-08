import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { callKey, err, ok, type CallFailure, type Result, type StepId } from '@edgar/core';
import { jsonb, transaction, type DatabaseTransaction } from '@edgar/database';
import { race } from '@edgar/database/harness';
import { sql } from 'kysely';
import { z } from 'zod';
import { defaultRetryPolicy, type RetryPolicy } from '../../src/budget/budget';
import {
  defineLocalStep,
  defineRemoteStep,
  defineWaitStep,
  Cancel,
  Jump,
  type Step,
} from '../../src/steps/define';
import { enqueueNotice } from '../../src/delivery/notify';
import { rateLimitWaits } from '../../src/machine/decide';
import { reap } from '../../src/scheduler/reaper';
import { wakeDue } from '../../src/scheduler/wake';
import { executeStep, insertStep } from '../../src/steps/execute';
import { cancelHeld, type Execution, type StepRow } from '../../src/steps/settle';
import { callMarginSeconds, newLeaseToken, type Fence } from '../../src/store/leases';
import { append } from '../../src/store/guard';
import { sendSignal } from '../../src/store/signals';
import {
  answersTold,
  claimRun,
  markReplay,
  release,
  runningRun,
  seedAnswerer,
  seedCardThread,
  startRun,
  toldOf,
} from '../seed';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function database(): FreshDatabase['database'] {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current.database;
}

beforeAll(async () => {
  fresh.current = await freshDatabase();
});

afterAll(async () => {
  await fresh.current?.drop();
});

/**
 * The execution of a held run.
 * @param fence The holder's fence.
 * @returns The execution.
 */
function execution(fence: Fence): Execution {
  return {
    database: database(),
    fence,
    release,
    signal: new AbortController().signal,
    deadline: new Date(Date.now() + 3_600_000),
    random: () => 0.5,
    leaseUntil: () => Date.now() + 30_000,
    log: () => undefined,
  };
}

/**
 * A wait on a person that takes any text.
 * @returns The step definition.
 */
function approval() {
  return defineWaitStep({
    name: 'approve',
    stage: 0,
    kind: 'wait',
    on: 'person',
    timeoutSeconds: null,
    input: z.string(),
    output: z.string(),
  });
}

/**
 * Creates a step row for a held run and reads it back as the executor does.
 * @param fence The holder's fence.
 * @param definition The step definition.
 * @returns The step row.
 */
async function stepOf(fence: Fence, definition: Step<unknown, unknown>): Promise<StepRow> {
  const inserted = await transaction(database(), (open) =>
    insertStep(open, {
      base: { runId: fence.runId, actor: { kind: 'holder', fence }, release },
      definition,
      seq: 0,
      iteration: 0,
      input: 'issue-7',
    }),
  );
  const id: StepId = inserted.ok ? inserted.value : fail();
  return readStep(id);
}

/**
 * Reads a step row as the executor does.
 * @param id The step.
 * @returns The step row.
 */
async function readStep(id: StepId): Promise<StepRow> {
  const row = await database()
    .selectFrom('steps')
    .select(['status', 'attempt', 'call_key', 'input'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return {
    id,
    status: row.status,
    attempt: row.attempt,
    callKey: row.call_key === null ? null : callKey.parse(row.call_key),
    input: row.input,
  };
}

/** An outage of git, which spends no attempt. */
const gitOutage: CallFailure & { readonly code: string } = {
  code: 'error_git_failed',
  kind: 'unavailable',
  retry: 'temporary',
  progress: 'not_sent',
};

/**
 * A remote step whose call answers as given.
 * @param name The step name.
 * @param answer What each call answers.
 * @returns The step definition.
 */
function outageStep(name: string, answer: () => Result<string, CallFailure>) {
  return defineRemoteStep({
    name,
    stage: 0,
    kind: 'remote',
    delivery: 'idempotent',
    retry: defaultRetryPolicy,
    input: z.string(),
    output: z.string(),
    target: (input) => input,
    call: async () => answer(),
  });
}

/**
 * Journals an outage requeue of a step some minutes ago, as the outcome commit writes it, at an earlier time.
 * @param fence The holder's fence.
 * @param step The step.
 * @param requeue How long ago, the seconds it waited, and whether it waited for a resource another run holds.
 * @returns Once journaled.
 */
async function requeuedAgo(
  fence: Fence,
  step: StepId,
  requeue: { readonly minutes: number; readonly waited: number; readonly queued?: true },
): Promise<void> {
  const queued = requeue.queued === undefined ? {} : { queued: true };
  const data = { afterSeconds: requeue.waited, step, kind: 'unavailable', ...queued };
  await transaction(database(), async (open) => {
    const run = await open
      .updateTable('runs')
      .set((builder) => ({ event_count: builder('event_count', '+', 1) }))
      .where('id', '=', fence.runId)
      .returning(['epoch', 'event_count'])
      .executeTakeFirstOrThrow();
    await open
      .insertInto('step_events')
      .values({
        run_id: fence.runId,
        n: run.event_count,
        step_id: null,
        epoch: run.epoch,
        type: 'run_requeued',
        actor_kind: 'engine',
        actor_id: 'scheduler',
        release,
        data: jsonb(data),
        at: sql<Date>`now() - make_interval(mins => ${requeue.minutes})`,
      })
      .execute();
    return ok(undefined);
  });
}

/**
 * Records a model request of a session of the step that completed some minutes ago, which is progress.
 * @param fence The holder's fence.
 * @param step The step.
 * @param minutes How long ago.
 * @returns Once recorded.
 */
async function answeredAgo(fence: Fence, step: StepId, minutes: number): Promise<void> {
  const run = await database()
    .selectFrom('runs')
    .select('project_id')
    .where('id', '=', fence.runId)
    .executeTakeFirstOrThrow();
  const session = await database()
    .insertInto('sessions')
    .values({
      run_id: fence.runId,
      step_id: step,
      runtime: 'edgar',
      model: 'test-model',
      prefix_sha256: Buffer.alloc(32),
      definition_sha256: Buffer.alloc(32),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await database()
    .insertInto('usage')
    .values({
      session_id: session.id,
      request_key: crypto.randomUUID(),
      run_id: fence.runId,
      project_id: run.project_id,
      model: 'test-model',
      input_tokens: 1,
      output_tokens: 1,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      price_id: sql<string>`(SELECT id FROM prices ORDER BY id LIMIT 1)`,
      cost_micro_usd: 0,
      complete: true,
      recorded_at: sql<Date>`now() - make_interval(mins => ${minutes})`,
    })
    .execute();
}

/**
 * The journal of a run, as event types.
 * @param fence The holder's fence.
 * @returns The event types in order.
 */
async function journal(fence: Fence): Promise<readonly string[]> {
  const rows = await database()
    .selectFrom('step_events')
    .select('type')
    .where('run_id', '=', fence.runId)
    .orderBy('n')
    .execute();
  return rows.map((row) => row.type);
}

/**
 * Stops a test whose setup is broken.
 * @returns Never.
 */
function fail(): never {
  throw new Error('the step could not be created');
}

/**
 * The failure code stored on a run's latest step.
 * @param fence The holder's fence.
 * @returns The code, or null.
 */
async function failureCode(fence: Fence): Promise<unknown> {
  const row = await database()
    .selectFrom('steps')
    .select(sql<unknown>`failure->>'code'`.as('code'))
    .where('run_id', '=', fence.runId)
    .orderBy('seq', 'desc')
    .executeTakeFirstOrThrow();
  return row.code;
}

const noAnswer: CallFailure = {
  kind: 'unavailable',
  retry: 'temporary',
  progress: 'sent_without_answer',
};

describe('executeStep', () => {
  test('fails only its own run when a local step throws, rolling its writes back and keeping error_step_threw', async () => {
    const fence = await runningRun(database());
    const broken = defineLocalStep({
      name: 'broken-local',
      stage: 0,
      kind: 'local',
      input: z.string(),
      output: z.string(),
      run: async (context) => {
        await context.transaction
          .updateTable('runs')
          .set({ title: 'Half written' })
          .where('id', '=', context.runId)
          .execute();
        throw new Error('a defect in the step');
      },
    });
    const outcome = await executeStep(execution(fence), broken, await stepOf(fence, broken));
    expect(outcome).toEqual(ok({ step: 'failed', run: 'failed' }));
    expect(await failureCode(fence)).toBe('error_step_threw');
    const run = await database()
      .selectFrom('runs')
      .select('title')
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(run.title).toBe('Test run');
  });

  test('fails a local or a remote step that has not started once the run is past its deadline, running neither', async () => {
    const ran: string[] = [];
    const local = defineLocalStep({
      name: 'late-local',
      stage: 0,
      kind: 'local',
      input: z.string(),
      output: z.string(),
      run: async () => {
        ran.push('local');
        return ok('done');
      },
    });
    const remote = defineRemoteStep({
      name: 'late-call',
      stage: 0,
      kind: 'remote',
      delivery: 'idempotent',
      retry: defaultRetryPolicy,
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: async () => {
        ran.push('remote');
        return ok('sent');
      },
    });
    for (const definition of [local, remote]) {
      const fence = await runningRun(database());
      const late = { ...execution(fence), deadline: new Date(Date.now() - 1000) };
      const outcome = await executeStep(late, definition, await stepOf(fence, definition));
      expect(outcome).toEqual(ok({ step: 'failed', run: 'failed' }));
      expect(await failureCode(fence)).toBe('error_run_deadline_passed');
    }
    expect(ran).toEqual([]);
  });

  test('fails a remote step whose call throws with error_step_threw, instead of the worker', async () => {
    const fence = await runningRun(database());
    const broken = defineRemoteStep({
      name: 'broken-call',
      stage: 0,
      kind: 'remote',
      delivery: 'idempotent',
      retry: defaultRetryPolicy,
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: () => Promise.reject(new Error('a defect in the call')),
    });
    const outcome = await executeStep(execution(fence), broken, await stepOf(fence, broken));
    expect(outcome).toEqual(ok({ step: 'failed', run: 'failed' }));
    expect(await failureCode(fence)).toBe('error_step_threw');
  });

  test('looks up a lookup step whose call threw, since the effect may have landed', async () => {
    const fence = await runningRun(database());
    const broken = defineRemoteStep({
      name: 'broken-send',
      stage: 0,
      kind: 'remote',
      delivery: 'lookup',
      retry: defaultRetryPolicy,
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: () => {
        throw new Error('a defect after the send');
      },
      lookup: async () => ok('posted'),
    });
    const outcome = await executeStep(execution(fence), broken, await stepOf(fence, broken));
    expect(outcome).toEqual(ok({ step: 'succeeded', run: 'running' }));
  });

  test('parks the run when the lookup itself throws, as a lookup that fails for good does', async () => {
    const fence = await runningRun(database());
    const broken = defineRemoteStep({
      name: 'broken-lookup',
      stage: 0,
      kind: 'remote',
      delivery: 'lookup',
      retry: defaultRetryPolicy,
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: async () => err(noAnswer),
      lookup: () => Promise.reject(new Error('a defect in the lookup')),
    });
    const outcome = await executeStep(execution(fence), broken, await stepOf(fence, broken));
    expect(outcome.ok).toBe(true);
    const run = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(run.status).toBe('parked');
  });
  test('commits the intent before the call is made', async () => {
    const fence = await runningRun(database());
    const seen: { status?: string; possiblySent?: boolean } = {};
    const comment = defineRemoteStep({
      name: 'comment',
      stage: 0,
      kind: 'remote',
      delivery: 'idempotent',
      retry: defaultRetryPolicy,
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: async () => {
        const row = await database()
          .selectFrom('steps')
          .select(['status', 'possibly_sent'])
          .where('run_id', '=', fence.runId)
          .executeTakeFirstOrThrow();
        seen.status = row.status;
        seen.possiblySent = row.possibly_sent;
        return ok('posted');
      },
    });
    const outcome = await executeStep(execution(fence), comment, await stepOf(fence, comment));
    expect(seen).toEqual({ status: 'running', possiblySent: true });
    expect(outcome).toEqual(ok({ step: 'succeeded', run: 'running' }));
    expect((await journal(fence)).slice(-2)).toEqual(['step_intent', 'step_succeeded']);
  });

  test('clears possibly_sent with step_unsent when the call never left', async () => {
    const fence = await runningRun(database());
    const label = defineRemoteStep({
      name: 'label',
      stage: 0,
      kind: 'remote',
      delivery: 'idempotent',
      retry: defaultRetryPolicy,
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: async () => err({ kind: 'conflict', retry: 'temporary', progress: 'not_sent' }),
    });
    const row = await stepOf(fence, label);
    const outcome = await executeStep(execution(fence), label, row);
    const after = await database()
      .selectFrom('steps')
      .select(['status', 'possibly_sent', 'attempt'])
      .where('id', '=', row.id)
      .executeTakeFirstOrThrow();
    expect(outcome).toEqual(ok({ step: 'pending', run: 'pending' }));
    expect(after).toEqual({ status: 'pending', possibly_sent: false, attempt: 1 });
    expect((await journal(fence)).slice(-3)).toEqual(['step_intent', 'step_unsent', 'step_retry']);
  });

  test('looks up a lookup step whose call got no answer, and records what the lookup found', async () => {
    const fence = await runningRun(database());
    const comment = defineRemoteStep({
      name: 'comment',
      stage: 0,
      kind: 'remote',
      delivery: 'lookup',
      retry: defaultRetryPolicy,
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: async () => err(noAnswer),
      lookup: async () => ok('posted'),
    });
    const row = await stepOf(fence, comment);
    const outcome = await executeStep(execution(fence), comment, row);
    const after = await database()
      .selectFrom('steps')
      .select(['status', 'output'])
      .where('id', '=', row.id)
      .executeTakeFirstOrThrow();
    expect(outcome).toEqual(ok({ step: 'succeeded', run: 'running' }));
    expect(after).toEqual({ status: 'succeeded', output: 'posted' });
    expect((await journal(fence)).slice(-3)).toEqual([
      'step_intent',
      'step_unknown',
      'step_looked_up',
    ]);
  });

  test("runs a lookup step under the limit it declares instead of a short call's, and keeps why a cut call left its effect unknown", async () => {
    const fence = await runningRun(database());
    const step = slowPush('slow-push', { attempts: 3, baseSeconds: 1, capSeconds: 1 }, 'pushed');
    const row = await stepOf(fence, step);
    const outcome = await executeStep(execution(fence), step, row);
    expect(outcome).toEqual(ok({ step: 'succeeded', run: 'running' }));
    expect((await journal(fence)).slice(-3)).toEqual([
      'step_intent',
      'step_unknown',
      'step_looked_up',
    ]);
    expect(await unknownFailure(fence)).toEqual({
      code: 'error_step_call_timed_out',
      message: 'Nothing answered within 1 s while working on issue-7.',
    });
  });

  test('fails a lookup step whose last call ran out of time and left nothing with that reason, never with a failure that has no code', async () => {
    const fence = await runningRun(database());
    const step = slowPush('cut-push', { attempts: 1, baseSeconds: 1, capSeconds: 1 }, 'absent');
    const outcome = await executeStep(execution(fence), step, await stepOf(fence, step));
    expect(outcome).toEqual(ok({ step: 'failed', run: 'failed' }));
    expect(await failureCode(fence)).toBe('error_step_call_timed_out');
  });

  test('fails a lookup step a crash cut on its last attempt, whose lookup finds nothing, with a code that says so', async () => {
    const fence = await runningRun(database());
    const step = slowPush('crashed-push', { attempts: 1, baseSeconds: 1, capSeconds: 1 }, 'absent');
    const row = await stepOf(fence, step);
    await database()
      .updateTable('steps')
      .set({ status: 'running', attempt: 1, possibly_sent: true })
      .where('id', '=', row.id)
      .execute();
    const outcome = await executeStep(execution(fence), step, await readStep(row.id));
    expect(outcome).toEqual(ok({ step: 'failed', run: 'failed' }));
    expect(await failureCode(fence)).toBe('error_step_unanswered');
  });

  test("succeeds a lookup step whose later attempt the target refused as a conflict when the lookup finds an earlier attempt's effect", async () => {
    const fence = await runningRun(database());
    const refused: CallFailure = { kind: 'conflict', retry: 'permanent', progress: 'refused' };
    const step = defineRemoteStep({
      name: 'raced-push',
      stage: 0,
      kind: 'remote',
      delivery: 'lookup',
      retry: defaultRetryPolicy,
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: async () => err(refused),
      lookup: async () => ok('pushed'),
    });
    const row = await stepOf(fence, step);
    await database().updateTable('steps').set({ attempt: 1 }).where('id', '=', row.id).execute();
    const outcome = await executeStep(execution(fence), step, await readStep(row.id));
    expect(outcome).toEqual(ok({ step: 'succeeded', run: 'running' }));
  });

  test('runs a local step inside its outcome commit, so a failure rolls its writes back', async () => {
    const fence = await runningRun(database());
    const rename = (title: string, result: 'ok' | 'fail') =>
      defineLocalStep({
        name: `rename-${result}`,
        stage: 0,
        kind: 'local',
        input: z.string(),
        output: z.string(),
        run: async (context) => {
          await context.transaction
            .updateTable('runs')
            .set({ title })
            .where('id', '=', context.runId)
            .execute();
          return result === 'ok'
            ? ok(title)
            : err({ kind: 'invalid', retry: 'permanent', progress: 'refused' });
        },
      });
    const failing = rename('Failed title', 'fail');
    const failed = await executeStep(execution(fence), failing, await stepOf(fence, failing));
    const run = await database()
      .selectFrom('runs')
      .select(['title', 'status'])
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(failed).toEqual(ok({ step: 'failed', run: 'failed' }));
    expect(run).toEqual({ title: 'Test run', status: 'failed' });
    expect((await journal(fence)).slice(-3)).toEqual(['step_started', 'step_failed', 'run_failed']);
  });

  test('tells the card once, and no thread, when a failed step fails the run, and a second pass tells nothing more', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    const failing = defineLocalStep({
      name: 'refuse',
      stage: 0,
      kind: 'local',
      input: z.string(),
      output: z.string(),
      run: async () => err({ kind: 'invalid', retry: 'permanent', progress: 'refused' }),
    });
    const row = await stepOf(fence, failing);
    await executeStep(execution(fence), failing, row);
    const again = await executeStep(execution(fence), failing, row);
    expect(again).toMatchObject({ ok: false, error: { code: 'error_run_moved' } });
    expect(await toldOf(database(), fence.runId)).toEqual({ comments: [1], notices: [] });
  });

  test('commits a local step and its writes together', async () => {
    const fence = await runningRun(database());
    const rename = defineLocalStep({
      name: 'rename',
      stage: 0,
      kind: 'local',
      input: z.string(),
      output: z.string(),
      run: async (context, input) => {
        await context.transaction
          .updateTable('runs')
          .set({ title: input })
          .where('id', '=', context.runId)
          .execute();
        return ok(input);
      },
    });
    const done = await executeStep(execution(fence), rename, await stepOf(fence, rename));
    const run = await database()
      .selectFrom('runs')
      .select('title')
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(done).toEqual(ok({ step: 'succeeded', run: 'running' }));
    expect(run.title).toBe('issue-7');
  });

  test('cancels the run when a local step returns a cancel, keeping its writes and the reason on the run', async () => {
    const fence = await runningRun(database());
    const reason = {
      code: 'error_flow_declined',
      kind: 'rejected',
      message: 'Edgar declined the card at triage: nothing to change',
      fix: 'Nothing to do.',
    } as const;
    const decline = defineLocalStep({
      name: 'decline',
      stage: 0,
      kind: 'local',
      input: z.string(),
      output: z.string(),
      run: async (context) => {
        await context.transaction
          .updateTable('runs')
          .set({ title: 'Declined title' })
          .where('id', '=', context.runId)
          .execute();
        return ok(new Cancel(reason));
      },
    });
    const done = await executeStep(execution(fence), decline, await stepOf(fence, decline));
    const run = await database()
      .selectFrom('runs')
      .select(['title', 'status', 'failure'])
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    const step = await database()
      .selectFrom('steps')
      .select('status')
      .where('run_id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(done).toEqual(ok({ step: 'cancelled', run: 'cancelled' }));
    expect(run).toMatchObject({
      title: 'Declined title',
      status: 'cancelled',
      failure: { code: 'error_flow_declined', message: reason.message },
    });
    expect(step.status).toBe('cancelled');
    expect((await journal(fence)).at(-1)).toBe('run_cancelled');
  });

  test("tells nobody that a run was cancelled, by a step's cancel or a member's: no card, no thread", async () => {
    const declined = await runningRun(database());
    const stopped = await runningRun(database());
    await seedCardThread(database(), declined.runId);
    await seedCardThread(database(), stopped.runId);
    const reason = {
      code: 'error_flow_declined',
      kind: 'rejected',
      message: 'No.',
      fix: 'None.',
    } as const;
    const decline = defineLocalStep({
      name: 'decline',
      stage: 0,
      kind: 'local',
      input: z.string(),
      output: z.string(),
      run: async () => ok(new Cancel(reason)),
    });
    await executeStep(execution(declined), decline, await stepOf(declined, decline));
    await transaction(database(), (open) => cancelHeld(open, execution(stopped)));
    for (const fence of [declined, stopped])
      expect(await toldOf(database(), fence.runId)).toEqual({ comments: [], notices: [] });
  });

  test('releases the lease and sets wake_at when a wait starts', async () => {
    const fence = await runningRun(database());
    const approve = defineWaitStep({
      name: 'approve',
      stage: 0,
      kind: 'wait',
      on: 'person',
      timeoutSeconds: 600,
      input: z.string(),
      output: z.unknown(),
    });
    const waited = await executeStep(execution(fence), approve, await stepOf(fence, approve));
    const run = await database()
      .selectFrom('runs')
      .select(['status', 'waiting_on', 'wake_at'])
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    const lease = await database()
      .selectFrom('leases')
      .select('epoch')
      .where('subject_id', '=', fence.runId)
      .executeTakeFirst();
    expect(waited).toEqual(ok({ step: 'waiting', run: 'waiting' }));
    expect(run).toMatchObject({ status: 'waiting', waiting_on: 'person' });
    expect(run.wake_at?.getTime()).toBeGreaterThan(Date.now());
    expect(lease).toBeUndefined();
  });

  test('ends a replay at a person wait cancelled as asked, keeping its question and queuing no ask', async () => {
    const fence = await runningRun(database());
    await markReplay(database(), fence.runId, fence.runId);
    await database()
      .insertInto('questions')
      .values({
        run_id: fence.runId,
        wait_step: 'approve',
        prompt: 'Keep the old sessions?',
        options: jsonb([{ optionId: 'stop', label: 'Stop' }]),
        recommendation: null,
      })
      .execute();
    const approve = approval();
    const row = await stepOf(fence, approve);
    expect(await executeStep(execution(fence), approve, row)).toEqual(
      ok({ step: 'cancelled', run: 'cancelled' }),
    );
    const run = await database()
      .selectFrom('runs')
      .select(['status', sql<string>`failure->>'code'`.as('code')])
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    const kept = await database()
      .selectFrom('questions')
      .select('wait_step')
      .where('run_id', '=', fence.runId)
      .execute();
    const outbox = await database()
      .selectFrom('outbox')
      .select('id')
      .where('run_id', '=', fence.runId)
      .execute();
    expect(run).toEqual({ status: 'cancelled', code: 'error_replay_asked' });
    expect((await readStep(row.id)).status).toBe('cancelled');
    expect(kept).toEqual([{ wait_step: 'approve' }]);
    expect(outbox).toEqual([]);
  });

  test("lets a replay's person wait take the answer Edgar kept for it, so the replay goes on", async () => {
    const fence = await runningRun(database());
    await markReplay(database(), fence.runId, fence.runId);
    await transaction(database(), (open) =>
      sendSignal(open, {
        runId: fence.runId,
        name: 'approve',
        dedupeKey: 'decided:approve',
        payload: 'yes',
        sender: { kind: 'engine', id: 'decide' },
        release,
      }),
    );
    const approve = approval();
    const row = await stepOf(fence, approve);
    expect(await executeStep(execution(fence), approve, row)).toEqual(
      ok({ step: 'succeeded', run: 'running' }),
    );
  });

  test("queues one ask that follows the question's notice and carries the wait step's id, and none for a wait nobody asked about", async () => {
    const [asked, silent] = [await runningRun(database()), await runningRun(database())];
    const card = {
      id: 'ENG-412',
      url: 'https://linear.example.com/ENG-412',
      title: 'Fix the login',
    };
    await database()
      .insertInto('questions')
      .values({
        run_id: asked.runId,
        wait_step: 'approve',
        prompt: 'Keep the old sessions?',
        options: jsonb([
          { optionId: 'work', label: 'Keep working' },
          { optionId: 'stop', label: 'Stop' },
        ]),
        recommendation: 'work',
      })
      .execute();
    await transaction(database(), async (open) => {
      await enqueueNotice(open, {
        runId: asked.runId,
        dedupeKey: `${asked.runId}:question:approve`,
        notice: { kind: 'question', card: { ...card, source: undefined }, question: 'Keep?' },
      });
      return ok(undefined);
    });
    const approve = defineWaitStep({
      name: 'approve',
      stage: 0,
      kind: 'wait',
      on: 'person',
      timeoutSeconds: null,
      input: z.string(),
      output: z.unknown(),
    });
    const row = await stepOf(asked, approve);
    expect(await executeStep(execution(asked), approve, row)).toEqual(
      ok({ step: 'waiting', run: 'waiting' }),
    );
    await executeStep(execution(silent), approve, await stepOf(silent, approve));
    const asks = await database()
      .selectFrom('outbox')
      .select(['run_id', 'payload'])
      .where(sql<boolean>`payload->>'kind' = 'ask'`)
      .execute();
    expect(asks).toEqual([
      {
        run_id: asked.runId,
        payload: {
          kind: 'ask',
          follows: `${asked.runId}:question:approve`,
          card,
          question: 'Keep the old sessions?',
          ask: {
            kind: 'question',
            questionId: row.id,
            options: [
              { id: 'work', label: 'Keep working' },
              { id: 'stop', label: 'Stop' },
            ],
            recommended: 'work',
          },
          people: [],
        },
      },
    ]);
  });

  test("lets a wait that outlives the deadline run to its own limit and moves the run's deadline there, while any other wait stays capped", async () => {
    const waited = async (outlivesDeadline: boolean) => {
      const fence = await runningRun(database());
      await database()
        .updateTable('runs')
        .set({ deadline_at: new Date(Date.now() + 60_000) })
        .where('id', '=', fence.runId)
        .execute();
      const merge = defineWaitStep({
        name: 'merge',
        stage: 0,
        kind: 'wait',
        on: 'signal',
        signal: 'pull',
        timeoutSeconds: 14 * 86_400,
        ...(outlivesDeadline ? { outlivesDeadline } : {}),
        input: z.string(),
        output: z.unknown(),
      });
      expect(await executeStep(execution(fence), merge, await stepOf(fence, merge))).toEqual(
        ok({ step: 'waiting', run: 'waiting' }),
      );
      return database()
        .selectFrom('runs')
        .select(['wake_at', 'deadline_at'])
        .where('id', '=', fence.runId)
        .executeTakeFirstOrThrow();
    };
    const thirteenDays = Date.now() + 13 * 86_400_000;
    const outliving = await waited(true);
    expect(outliving.wake_at?.getTime()).toBeGreaterThan(thirteenDays);
    expect(outliving.deadline_at).toEqual(outliving.wake_at ?? new Date(0));
    const capped = await waited(false);
    expect(capped.wake_at).toEqual(capped.deadline_at);
    expect(capped.deadline_at.getTime()).toBeLessThan(Date.now() + 120_000);
  });

  test('ends a wait no later than the end its input keeps, so a wait entered again never restarts its limit, and one with none waits its whole limit', async () => {
    const waited = async (until: number) => {
      const fence = await runningRun(database());
      const merge = defineWaitStep({
        name: 'merge',
        stage: 0,
        kind: 'wait',
        on: 'signal',
        signal: 'pull',
        timeoutSeconds: 14 * 86_400,
        outlivesDeadline: true,
        endsBy: () => (until === 0 ? undefined : new Date(until)),
        input: z.string(),
        output: z.unknown(),
      });
      expect(await executeStep(execution(fence), merge, await stepOf(fence, merge))).toEqual(
        ok({ step: 'waiting', run: 'waiting' }),
      );
      return database()
        .selectFrom('runs')
        .select(['wake_at', 'deadline_at'])
        .where('id', '=', fence.runId)
        .executeTakeFirstOrThrow();
    };
    const end = Date.now() + 2 * 86_400_000;
    const kept = await waited(end);
    expect(kept.wake_at?.getTime()).toBe(end);
    expect(kept.deadline_at.getTime()).toBe(end);
    const whole = await waited(0);
    expect(whole.wake_at?.getTime()).toBeGreaterThan(Date.now() + 13 * 86_400_000);
  });

  test('stops the deadline clock while a time wait waits, so a run that waits 3 days keeps exactly the working time it had and runs its next step', async () => {
    const fence = await runningRun(database());
    await database()
      .updateTable('runs')
      .set({ deadline_at: sql<Date>`now() + interval '60 seconds'` })
      .where('id', '=', fence.runId)
      .execute();
    const pause = defineWaitStep({
      name: 'pause',
      stage: 0,
      kind: 'wait',
      on: 'time',
      timeoutSeconds: 3 * 86_400,
      input: z.string(),
      output: z.unknown(),
    });
    expect(await executeStep(execution(fence), pause, await stepOf(fence, pause))).toEqual(
      ok({ step: 'waiting', run: 'waiting' }),
    );
    const left = () =>
      database()
        .selectFrom('runs')
        .select(['status', 'deadline_at'])
        .select(sql<number>`extract(epoch from deadline_at - now())::float`.as('seconds'))
        .select(sql<number>`extract(epoch from wake_at - now())::float`.as('wakes'))
        .where('id', '=', fence.runId)
        .executeTakeFirstOrThrow();
    const entered = await left();
    expect(entered.wakes).toBeGreaterThan(3 * 86_400 - 5);
    expect(entered.seconds - entered.wakes).toBeCloseTo(60, 0);
    await database()
      .updateTable('runs')
      .set({
        wake_at: sql<Date>`wake_at - interval '3 days 5 seconds'`,
        deadline_at: sql<Date>`deadline_at - interval '3 days 5 seconds'`,
      })
      .where('id', '=', fence.runId)
      .execute();
    await database().deleteFrom('leases').where('subject_id', '=', fence.runId).execute();
    await wakeDue(database(), release, 100);
    const woken = await left();
    expect(woken.status).toBe('pending');
    expect(woken.seconds).toBeCloseTo(60, 0);
    const next = defineLocalStep({
      name: 'next',
      stage: 0,
      kind: 'local',
      input: z.string(),
      output: z.string(),
      run: async () => ok('done'),
    });
    const later = await runningRun(database());
    const resumed = { ...execution(later), deadline: woken.deadline_at };
    const outcome = await executeStep(resumed, next, await stepOf(later, next));
    expect(outcome.ok && outcome.value.step).toBe('succeeded');
  });

  test('finishes a wait step with a signal sent before the step started', async () => {
    const fence = await runningRun(database());
    await transaction(database(), (open) =>
      sendSignal(open, {
        runId: fence.runId,
        name: 'go',
        dedupeKey: 'early',
        payload: { go: true },
        sender: { kind: 'member', id: 'someone' },
        release,
      }),
    );
    const go = defineWaitStep({
      name: 'go-ahead',
      stage: 0,
      kind: 'wait',
      on: 'signal',
      signal: 'go',
      timeoutSeconds: 600,
      input: z.string(),
      output: z.unknown(),
    });
    const row = await stepOf(fence, go);
    const outcome = await executeStep(execution(fence), go, row);
    const after = await database()
      .selectFrom('steps')
      .select(['status', 'output'])
      .where('id', '=', row.id)
      .executeTakeFirstOrThrow();
    expect(outcome).toEqual(ok({ step: 'succeeded', run: 'running' }));
    expect(after).toEqual({ status: 'succeeded', output: { go: true } });
  });

  test('refuses a kept signal its wait cannot read and keeps waiting, then takes a readable answer under the same dedupe key and tells only that one', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    const email = await seedAnswerer(database());
    const answer = (payload: { readonly [key: string]: string }) =>
      transaction(database(), (open) =>
        sendSignal(open, {
          runId: fence.runId,
          name: 'blocked',
          dedupeKey: 'question:blocked',
          payload,
          sender: { kind: 'member', id: 'someone' },
          release,
          answeredBy: email,
          answer: payload.text ?? 'One more round',
        }),
      );
    await answer({ text: 'Use GO 1.27.2 instead' });
    const blocked = defineWaitStep({
      name: 'blocked',
      stage: 0,
      kind: 'wait',
      on: 'person',
      timeoutSeconds: null,
      input: z.string(),
      output: z.strictObject({ answer: z.enum(['one_more_round', 'stop']) }),
    });
    const row = await stepOf(fence, blocked);
    const waited = await executeStep(execution(fence), blocked, row);
    const signals = () =>
      database()
        .selectFrom('signals')
        .select(['status', 'consumed_by'])
        .where('run_id', '=', fence.runId)
        .orderBy('created_at')
        .execute();
    const run = () =>
      database()
        .selectFrom('runs')
        .select(['status', 'failure'])
        .where('id', '=', fence.runId)
        .executeTakeFirstOrThrow();
    expect(waited).toEqual(ok({ step: 'waiting', run: 'waiting' }));
    expect(await run()).toEqual({ status: 'waiting', failure: null });
    expect(await signals()).toEqual([{ status: 'refused', consumed_by: null }]);
    expect(await answersTold(database(), fence.runId)).toEqual([]);
    expect(await answer({ answer: 'one_more_round' })).toMatchObject({
      ok: true,
      value: { repeated: false },
    });
    expect((await run()).status).toBe('pending');
    expect(await answersTold(database(), fence.runId)).toEqual([]);
    const again = await claimRun(database(), fence.runId);
    await startRun(database(), again);
    const taken = await executeStep(execution(again), blocked, await readStep(row.id));
    const step = await database()
      .selectFrom('steps')
      .select(['status', 'output'])
      .where('id', '=', row.id)
      .executeTakeFirstOrThrow();
    expect(taken).toEqual(ok({ step: 'succeeded', run: 'running' }));
    expect(step).toEqual({ status: 'succeeded', output: { answer: 'one_more_round' } });
    expect(await signals()).toEqual([
      { status: 'refused', consumed_by: null },
      { status: 'consumed', consumed_by: row.id },
    ]);
    expect(await answersTold(database(), fence.runId)).toMatchObject([
      {
        payload: {
          kind: 'question_update',
          question: `${fence.runId}:question`,
          update: { kind: 'answered', by: { name: 'Jane Doe', email }, answer: 'One more round' },
        },
      },
    ]);
  });

  test('tells an answer once when it was clicked twice, also after the release before told a refused answer of the same question', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    await database()
      .insertInto('outbox')
      .values({
        subscriber: 'notifier',
        run_id: fence.runId,
        dedupe_key: `${fence.runId}:answered:question:1`,
        payload: jsonb({ kind: 'question_update' }),
        max_attempts: 5,
      })
      .execute();
    const email = await seedAnswerer(database());
    const click = () =>
      transaction(database(), (open) =>
        sendSignal(open, {
          runId: fence.runId,
          name: 'approve',
          dedupeKey: 'question:1',
          payload: 'yes',
          sender: { kind: 'member', id: 'someone' },
          release,
          answeredBy: email,
        }),
      );
    await click();
    expect(await click()).toMatchObject({ ok: true, value: { repeated: true } });
    const approve = approval();
    await executeStep(execution(fence), approve, await stepOf(fence, approve));
    expect((await answersTold(database(), fence.runId)).map((row) => row.payload)).toEqual([
      { kind: 'question_update' },
      {
        kind: 'question_update',
        question: `${fence.runId}:question`,
        update: { kind: 'answered', by: { name: 'Jane Doe', email } },
      },
    ]);
  });

  test('tells nobody when the wait lost its fence, and keeps the answer for the next holder', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    const email = await seedAnswerer(database());
    await transaction(database(), (open) =>
      sendSignal(open, {
        runId: fence.runId,
        name: 'approve',
        dedupeKey: 'question:1',
        payload: 'yes',
        sender: { kind: 'member', id: 'someone' },
        release,
        answeredBy: email,
      }),
    );
    const approve = approval();
    const row = await stepOf(fence, approve);
    const forged = { ...fence, token: newLeaseToken() };
    const refused = await executeStep(execution(forged), approve, row);
    expect(refused).toMatchObject({ ok: false, error: { code: 'error_run_moved' } });
    expect(await answersTold(database(), fence.runId)).toEqual([]);
    expect(await executeStep(execution(fence), approve, row)).toEqual(
      ok({ step: 'succeeded', run: 'running' }),
    );
    expect(await answersTold(database(), fence.runId)).toHaveLength(1);
  });

  test.each([
    ['a member, quoting their words on one line, cut at a word', 'member', true],
    ['nobody for an email that is no member', 'stranger', false],
    ['nobody for a member who was archived', 'archived', false],
    ['nobody for an answer no person is named for', 'unnamed', false],
  ] as const)('the taken answer tells the thread of %s', async (_name, who, told) => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    const member = await seedAnswerer(database());
    if (who === 'archived')
      await database()
        .updateTable('members')
        .set({ archived_at: sql<Date>`now()` })
        .where('email', '=', member)
        .execute();
    const email = who === 'stranger' ? `${crypto.randomUUID()}@example.com` : member;
    const words = `  Option A,\n\n because ${'it fits '.repeat(60)}`;
    await transaction(database(), (open) =>
      sendSignal(open, {
        runId: fence.runId,
        name: 'approve',
        dedupeKey: 'question:1',
        payload: 'yes',
        sender: { kind: 'member', id: 'someone' },
        release,
        ...(who === 'unnamed' ? {} : { answeredBy: email, answer: words }),
      }),
    );
    const approve = approval();
    const taken = await executeStep(execution(fence), approve, await stepOf(fence, approve));
    const quote = `Option A, because ${'it fits '.repeat(35).trim()}…`;
    const update = { kind: 'answered', by: { name: 'Jane Doe', email }, answer: quote };
    expect(taken).toEqual(ok({ step: 'succeeded', run: 'running' }));
    expect(quote.length).toBeLessThanOrEqual(301);
    expect((await answersTold(database(), fence.runId)).map((row) => row.payload)).toEqual(
      told ? [{ kind: 'question_update', question: `${fence.runId}:question`, update }] : [],
    );
  });

  test('never calls a lookup step once the lease ran out under a stopped holder', async () => {
    const fence = await runningRun(database());
    const calls: string[] = [];
    const comment = defineRemoteStep({
      name: 'late-comment',
      stage: 0,
      kind: 'remote',
      delivery: 'lookup',
      retry: defaultRetryPolicy,
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: async () => {
        calls.push('call');
        return ok('posted');
      },
      lookup: async () => {
        calls.push('lookup');
        return ok('absent');
      },
    });
    const stopped = { ...execution(fence), leaseUntil: () => Date.now() - 1 };
    const outcome = await executeStep(stopped, comment, await stepOf(fence, comment));
    expect(outcome).toMatchObject({ ok: false, error: { code: 'error_lease_lost' } });
    expect(calls).toEqual([]);
  });

  test('fails a lookup step whose effect is absent once it has no attempt left', async () => {
    const fence = await runningRun(database());
    const once = defineRemoteStep({
      name: 'once',
      stage: 0,
      kind: 'remote',
      delivery: 'lookup',
      retry: { attempts: 1, baseSeconds: 1, capSeconds: 1 },
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: async () => err(noAnswer),
      lookup: async () => ok('absent'),
    });
    const outcome = await executeStep(execution(fence), once, await stepOf(fence, once));
    expect(outcome).toEqual(ok({ step: 'failed', run: 'failed' }));
  });

  test('refuses to create a step for a holder whose fence is stale', async () => {
    const fence = await runningRun(database());
    const forged = { ...fence, token: newLeaseToken() };
    const rename = defineLocalStep({
      name: 'forged',
      stage: 0,
      kind: 'local',
      input: z.string(),
      output: z.string(),
      run: async (_context, input) => ok(input),
    });
    const inserted = await transaction(database(), (open) =>
      insertStep(open, {
        base: { runId: fence.runId, actor: { kind: 'holder', fence: forged }, release },
        definition: rename,
        seq: 0,
        iteration: 0,
        input: 'x',
      }),
    );
    const rows = await database()
      .selectFrom('steps')
      .select('id')
      .where('run_id', '=', fence.runId)
      .execute();
    expect(inserted).toMatchObject({ ok: false, error: { code: 'error_run_moved' } });
    expect(rows).toEqual([]);
  });

  test('refuses the intent of a remote step once a cancel was asked, and never calls it', async () => {
    const fence = await runningRun(database());
    const calls: string[] = [];
    const comment = defineRemoteStep({
      name: 'asked-to-stop',
      stage: 0,
      kind: 'remote',
      delivery: 'idempotent',
      retry: defaultRetryPolicy,
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: async () => {
        calls.push('call');
        return ok('posted');
      },
    });
    const row = await stepOf(fence, comment);
    await database()
      .updateTable('runs')
      .set({ cancel_requested_at: new Date() })
      .where('id', '=', fence.runId)
      .execute();
    const outcome = await executeStep(execution(fence), comment, row);
    expect(outcome).toMatchObject({ ok: false, error: { code: 'error_run_cancel_requested' } });
    expect(calls).toEqual([]);
  });

  test('a rate-limited step waits out the limit and moves the run deadline by its wait, where an outage keeps it', async () => {
    const limitedFence = await runningRun(database());
    const outageFence = await runningRun(database());
    const failing = (name: string, failure: CallFailure) =>
      defineRemoteStep({
        name,
        stage: 0,
        kind: 'remote',
        delivery: 'idempotent',
        retry: defaultRetryPolicy,
        input: z.string(),
        output: z.string(),
        target: (input) => input,
        call: async () => err(failure),
      });
    const limited = failing('limited', {
      kind: 'rate_limited',
      retry: 'temporary',
      progress: 'refused',
      retryAt: new Date(Date.now() + 600_000),
    });
    const outage = failing('outage', {
      kind: 'unavailable',
      retry: 'temporary',
      progress: 'not_sent',
    });
    const deadlines = async () =>
      database()
        .selectFrom('runs')
        .select(['id', 'deadline_at', 'deadline_seconds', 'created_at'])
        .where('id', 'in', [limitedFence.runId, outageFence.runId])
        .execute();
    const before = await deadlines();
    await executeStep(execution(limitedFence), limited, await stepOf(limitedFence, limited));
    await executeStep(execution(outageFence), outage, await stepOf(outageFence, outage));
    const after = await deadlines();
    const moved = (id: string) =>
      (after.find((row) => row.id === id)?.deadline_at.getTime() ?? 0) -
      (before.find((row) => row.id === id)?.deadline_at.getTime() ?? 0);
    const waited = await database()
      .selectFrom('step_events')
      .select(sql<number>`(data->>'afterSeconds')::int`.as('seconds'))
      .where('run_id', '=', limitedFence.runId)
      .where('type', '=', 'run_requeued')
      .executeTakeFirstOrThrow();
    expect(waited.seconds).toBeGreaterThanOrEqual(600);
    expect([moved(limitedFence.runId), moved(outageFence.runId)]).toEqual([
      waited.seconds * 1000,
      0,
    ]);
    const kept = before.find((row) => row.id === limitedFence.runId);
    const window = Math.round(
      ((kept?.deadline_at.getTime() ?? 0) - (kept?.created_at.getTime() ?? 0)) / 1000,
    );
    expect(after.find((row) => row.id === limitedFence.runId)?.deadline_seconds).toBe(window);
  });

  test('a step whose outages requeued it many times still waits out its first rate limit', async () => {
    const fence = await runningRun(database());
    const limited = defineRemoteStep({
      name: 'limited-after-outages',
      stage: 0,
      kind: 'remote',
      delivery: 'idempotent',
      retry: defaultRetryPolicy,
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: async () =>
        err({
          kind: 'rate_limited',
          retry: 'temporary',
          progress: 'refused',
          retryAt: new Date(Date.now() + 600_000),
        }),
    });
    const row = await stepOf(fence, limited);
    for (let index = 0; index < rateLimitWaits; index += 1)
      await transaction(database(), (open) =>
        append(open, {
          runId: fence.runId,
          actor: { kind: 'engine', id: 'scheduler' },
          release,
          event: {
            type: 'run_requeued',
            data: { afterSeconds: 1, step: row.id, kind: 'unavailable' },
          },
        }),
      );
    const outcome = await executeStep(execution(fence), limited, row);
    expect(outcome).toEqual(ok({ step: 'pending', run: 'pending' }));
    expect((await journal(fence)).at(-1)).toBe('run_requeued');
  });

  test('waits out an outage it waited 45 minutes for and goes on once it passes', async () => {
    const fence = await runningRun(database());
    const answers: Result<string, CallFailure>[] = [err(gitOutage), ok('done')];
    const flaky = outageStep('flaky', () => answers.shift() ?? ok('done'));
    const row = await stepOf(fence, flaky);
    await requeuedAgo(fence, row.id, { minutes: 45, waited: 45 * 60 });
    expect(await executeStep(execution(fence), flaky, row)).toEqual(
      ok({ step: 'pending', run: 'pending' }),
    );
    await database()
      .updateTable('runs')
      .set({ ready_at: sql<Date>`now()` })
      .where('id', '=', fence.runId)
      .execute();
    const again = await claimRun(database(), fence.runId);
    await startRun(database(), again);
    expect(await executeStep(execution(again), flaky, await readStep(row.id))).toEqual(
      ok({ step: 'succeeded', run: 'running' }),
    );
  });

  test('fails a step that waited out one outage for two hours as exhausted with that outage, so the run ends', async () => {
    const fence = await runningRun(database());
    const stuck = outageStep('stuck', () => err(gitOutage));
    const row = await stepOf(fence, stuck);
    await requeuedAgo(fence, row.id, { minutes: 121, waited: 7_100 });
    await requeuedAgo(fence, row.id, { minutes: 1, waited: 100 });
    const outcome = await executeStep(execution(fence), stuck, row);
    expect(outcome).toEqual(ok({ step: 'failed', run: 'failed' }));
    const failed = await database()
      .selectFrom('steps')
      .select(sql<string>`failure->>'code'`.as('code'))
      .select(sql<string>`failure->>'retry'`.as('retry'))
      .where('id', '=', row.id)
      .executeTakeFirstOrThrow();
    expect(failed).toEqual({ code: 'error_git_failed', retry: 'exhausted' });
  });

  test('counts only the waits of an outage, so a try that ran for hours between two outages does not end the step', async () => {
    const fence = await runningRun(database());
    const slow = outageStep('slow', () => err(gitOutage));
    const row = await stepOf(fence, slow);
    await requeuedAgo(fence, row.id, { minutes: 180, waited: 10 });
    expect(await executeStep(execution(fence), slow, row)).toEqual(
      ok({ step: 'pending', run: 'pending' }),
    );
  });

  test('fails a step whose outage began eight hours ago as exhausted, though its calls hung so long that it waited little', async () => {
    const fence = await runningRun(database());
    const hung = outageStep('hung', () => err(gitOutage));
    const row = await stepOf(fence, hung);
    await requeuedAgo(fence, row.id, { minutes: 8 * 60 + 1, waited: 10 });
    expect(await executeStep(execution(fence), hung, row)).toEqual(
      ok({ step: 'failed', run: 'failed' }),
    );
  });

  test('starts an outage afresh after a wait for a resource another run held, so a long wait for it does not end the step at the next outage', async () => {
    const fence = await runningRun(database());
    const pooled = outageStep('pooled', () => err(gitOutage));
    const row = await stepOf(fence, pooled);
    await requeuedAgo(fence, row.id, { minutes: 10 * 60, waited: 10 });
    await requeuedAgo(fence, row.id, { minutes: 60, waited: 9 * 3600, queued: true });
    expect(await executeStep(execution(fence), pooled, row)).toEqual(
      ok({ step: 'pending', run: 'pending' }),
    );
  });

  test("counts an outage only from the step's last progress, so outages a model answer separated do not add up", async () => {
    const fence = await runningRun(database());
    const blip = outageStep('blip', () => err(gitOutage));
    const row = await stepOf(fence, blip);
    await requeuedAgo(fence, row.id, { minutes: 180, waited: 7_300 });
    await answeredAgo(fence, row.id, 60);
    await requeuedAgo(fence, row.id, { minutes: 30, waited: 30 });
    expect(await executeStep(execution(fence), blip, row)).toEqual(
      ok({ step: 'pending', run: 'pending' }),
    );
  });

  test('waits for a slot environment another run holds for three hours and more, recording that it is queued', async () => {
    const fence = await runningRun(database());
    const busy = outageStep('busy', () => err({ ...gitOutage, queued: true }));
    const row = await stepOf(fence, busy);
    await requeuedAgo(fence, row.id, { minutes: 180, waited: 3 * 3600, queued: true });
    expect(await executeStep(execution(fence), busy, row)).toEqual(
      ok({ step: 'pending', run: 'pending' }),
    );
    const last = await database()
      .selectFrom('step_events')
      .select('data')
      .where('run_id', '=', fence.runId)
      .orderBy('n', 'desc')
      .executeTakeFirstOrThrow();
    expect(last.data).toMatchObject({ step: row.id, kind: 'unavailable', queued: true });
  });

  test('backs an outage off longer with each outage requeue of its step, and records why it requeued', async () => {
    const fence = await runningRun(database());
    const outage: CallFailure & { readonly code: string } = {
      code: 'error_git_failed',
      kind: 'unavailable',
      retry: 'temporary',
      progress: 'not_sent',
    };
    const verify = defineRemoteStep({
      name: 'verify',
      stage: 0,
      kind: 'remote',
      delivery: 'idempotent',
      retry: defaultRetryPolicy,
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: async () => err(outage),
    });
    const row = await stepOf(fence, verify);
    const earlier = [
      { afterSeconds: 1, step: row.id, kind: 'unavailable', code: 'error_git_failed' },
      { afterSeconds: 1, step: row.id, kind: 'unavailable', code: 'error_git_failed' },
      { afterSeconds: 1, step: row.id, kind: 'unavailable', code: 'error_git_failed' },
      { step: row.id, lookup: 'unavailable' },
    ];
    for (const data of earlier)
      await transaction(database(), (open) =>
        append(open, {
          runId: fence.runId,
          actor: { kind: 'engine', id: 'scheduler' },
          release,
          event: { type: 'run_requeued', data },
        }),
      );
    const outcome = await executeStep(execution(fence), verify, row);
    const last = await database()
      .selectFrom('step_events')
      .select('data')
      .where('run_id', '=', fence.runId)
      .orderBy('n', 'desc')
      .executeTakeFirstOrThrow();
    expect(outcome).toEqual(ok({ step: 'pending', run: 'pending' }));
    expect(last.data).toEqual({
      afterSeconds: 8,
      step: row.id,
      kind: 'unavailable',
      code: 'error_git_failed',
    });
  });

  test('waits for a call that answered late before its lookup, and only logs the late answer', async () => {
    const fence = await runningRun(database());
    const seen = { inFlight: false, landed: false, lookedInFlight: false };
    const step = defineRemoteStep({
      name: 'late-answer',
      stage: 0,
      kind: 'remote',
      delivery: 'lookup',
      retry: defaultRetryPolicy,
      input: z.string(),
      output: z.string(),
      target: (input) => input,
      call: async () => {
        seen.inFlight = true;
        await Bun.sleep(400);
        seen.inFlight = false;
        seen.landed = true;
        return ok('posted');
      },
      lookup: async () => {
        seen.lookedInFlight ||= seen.inFlight;
        return ok(seen.landed ? 'posted' : 'absent');
      },
    });
    const row = await stepOf(fence, step);
    const logged: unknown[] = [];
    const short: Execution = {
      ...execution(fence),
      leaseUntil: () => Date.now() + callMarginSeconds * 1000 + 300,
      log: (_level, _message, fields) => {
        logged.push(fields);
      },
    };
    const outcome = await executeStep(short, step, row);
    expect(seen.lookedInFlight).toBe(false);
    expect(outcome).toEqual(ok({ step: 'succeeded', run: 'running' }));
    expect(logged).toEqual([{ run: fence.runId, step: 'late-answer', key: row.callKey }]);
  });

  test('requeues the run after a temporary lookup failure, with the step left unknown', async () => {
    const fence = await runningRun(database());
    const step = lookupStep('lookup-requeue', defaultRetryPolicy, noAnswer);
    const outcome = await executeStep(execution(fence), step, await stepOf(fence, step));
    const run = await database()
      .selectFrom('runs')
      .select(['status', 'ready_at'])
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(outcome).toEqual(ok({ step: 'unknown', run: 'pending' }));
    expect(run.status).toBe('pending');
    expect(run.ready_at.getTime()).toBeGreaterThan(Date.now());
    expect((await journal(fence)).at(-1)).toBe('run_requeued');
  });

  test('parks the run for a person once its lookups are spent or its deadline is near', async () => {
    const spentFence = await runningRun(database());
    const spent = lookupStep(
      'lookup-spent',
      { attempts: 1, baseSeconds: 1, capSeconds: 1 },
      noAnswer,
    );
    const lateFence = await runningRun(database());
    const late = lookupStep('lookup-late', defaultRetryPolicy, noAnswer);
    const outcomes = [
      await executeStep(execution(spentFence), spent, await stepOf(spentFence, spent)),
      await executeStep(
        { ...execution(lateFence), deadline: new Date(Date.now() + 100) },
        late,
        await stepOf(lateFence, late),
      ),
    ];
    const runs = await database()
      .selectFrom('runs')
      .select(['status', 'park_reason'])
      .where('id', 'in', [spentFence.runId, lateFence.runId])
      .execute();
    expect(outcomes).toEqual([
      ok({ step: 'unknown', run: 'parked' }),
      ok({ step: 'unknown', run: 'parked' }),
    ]);
    expect(runs).toEqual([
      { status: 'parked', park_reason: 'outcome_unknown' },
      { status: 'parked', park_reason: 'outcome_unknown' },
    ]);
  });

  test('parks the run at once when the lookup fails for good', async () => {
    const fence = await runningRun(database());
    const step = lookupStep('lookup-permanent', defaultRetryPolicy, {
      kind: 'unavailable',
      retry: 'permanent',
      progress: 'refused',
    });
    const outcome = await executeStep(execution(fence), step, await stepOf(fence, step));
    expect(outcome).toEqual(ok({ step: 'unknown', run: 'parked' }));
    expect((await journal(fence)).at(-1)).toBe('run_parked');
  });

  test('tells the card once, and no thread, when it parks a run whose outcome nobody knows', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    const step = lookupStep('lookup-told', defaultRetryPolicy, {
      kind: 'unavailable',
      retry: 'permanent',
      progress: 'refused',
    });
    const row = await stepOf(fence, step);
    await executeStep(execution(fence), step, row);
    await executeStep(execution(fence), step, await readStep(row.id));
    expect(await toldOf(database(), fence.runId)).toEqual({ comments: [1], notices: [] });
  });
});

/**
 * A lookup step whose call gets no answer and whose lookup fails.
 * @param name The step's name.
 * @param retry Its retry policy.
 * @param failure What its lookup returns.
 * @returns The step.
 */
function lookupStep(
  name: string,
  retry: RetryPolicy,
  failure: CallFailure,
): Step<unknown, unknown> {
  return defineRemoteStep({
    name,
    stage: 0,
    kind: 'remote',
    delivery: 'lookup',
    retry,
    input: z.string(),
    output: z.string(),
    target: (input) => input,
    call: async () => err(noAnswer),
    lookup: async () => err(failure),
  });
}

/**
 * Builds a lookup step whose call outlives the one-second limit it declares, so the limit cuts it, and whose lookup answers as given.
 * @param name The step name.
 * @param retry The retry policy.
 * @param found What the lookup answers.
 * @returns The step.
 */
function slowPush(name: string, retry: RetryPolicy, found: string): Step<unknown, unknown> {
  return defineRemoteStep({
    name,
    stage: 0,
    kind: 'remote',
    delivery: 'lookup',
    retry,
    runSeconds: 1,
    input: z.string(),
    output: z.string(),
    target: (input) => input,
    call: (_context, _input, _key, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve(ok('late')), { once: true });
      }),
    lookup: async () => ok(found),
  });
}

/**
 * The failure code and message a run's latest step_unknown event keeps.
 * @param fence The run's fence.
 * @returns The code and the message, each null when the event keeps none.
 */
async function unknownFailure(fence: Fence): Promise<unknown> {
  return database()
    .selectFrom('step_events')
    .select([
      sql<unknown>`data->'failure'->>'code'`.as('code'),
      sql<unknown>`data->'failure'->>'message'`.as('message'),
    ])
    .where('run_id', '=', fence.runId)
    .where('type', '=', 'step_unknown')
    .orderBy('n', 'desc')
    .executeTakeFirstOrThrow();
}

/**
 * Hands a held run to a new holder, as a reaper and a claim do after its lease lapsed.
 * @param fence The old holder's fence.
 * @returns The new holder's fence.
 */
async function takeOver(fence: Fence): Promise<Fence> {
  await database()
    .updateTable('leases')
    .set({ expires_at: sql<Date>`now() - interval '1 second'` })
    .where('subject_id', '=', fence.runId)
    .execute();
  const reaped = await reap(database(), { release, limit: 50, random: () => 0.5 });
  if (!reaped.ok) throw new Error('the reaper failed', { cause: reaped.error });
  await database()
    .updateTable('runs')
    .set({ ready_at: sql<Date>`now()` })
    .where('id', '=', fence.runId)
    .execute();
  const taken = await claimRun(database(), fence.runId);
  await startRun(database(), taken);
  return taken;
}

describe('a looped step', () => {
  test('lets only the current holder of two racing ones create its next iteration', async () => {
    const fence = await runningRun(database());
    const review = defineLocalStep({
      name: 'review',
      stage: 0,
      kind: 'local',
      jumps: ['review'],
      input: z.string(),
      output: z.string(),
      run: async (_context, input) => ok(new Jump('review', input)),
    });
    const first = await executeStep(execution(fence), review, await stepOf(fence, review));
    const taken = await takeOver(fence);
    const insert =
      (holder: Fence) => async (open: DatabaseTransaction, meet: () => Promise<void>) => {
        await meet();
        return insertStep(open, {
          base: { runId: holder.runId, actor: { kind: 'holder', fence: holder }, release },
          definition: review,
          seq: 1,
          iteration: 1,
          input: 'issue-7',
        });
      };
    const [stale, current] = await race(database(), insert(fence), insert(taken));
    const rows = await database()
      .selectFrom('steps')
      .select(['iteration', 'jump_to'])
      .where('run_id', '=', fence.runId)
      .orderBy('seq')
      .execute();
    expect(first).toEqual(ok({ step: 'succeeded', run: 'running' }));
    expect(stale).toMatchObject({ ok: false, error: { code: 'error_run_moved' } });
    expect(current.ok).toBe(true);
    expect(rows).toEqual([
      { iteration: 0, jump_to: 'review' },
      { iteration: 1, jump_to: null },
    ]);
  });
});
