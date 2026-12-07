import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  memberId,
  microUsd,
  ok,
  type Problem,
  type ProjectId,
  type Result,
  type RunId,
} from '@edgar/core';
import { transaction, type Database, type JsonValue } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql, TableNode, type RootOperationNode } from 'kysely';
import { z } from 'zod';
import { defaultRetryPolicy } from '../../src/budget/budget';
import { startEngine, type Engine } from '../../src/scheduler/loop';
import { notifyWake, pause } from '../../src/scheduler/wake';
import {
  defineLocalStep,
  defineRemoteStep,
  defineWaitStep,
  defineWorkflow,
  Jump,
  type RemoteStep,
  type Step,
  type Workflow,
} from '../../src/steps/define';
import { cancelRun } from '../../src/store/cancel';
import { createRun } from '../../src/store/runs';
import { sendSignal } from '../../src/store/signals';
import { builtInDelivery, builtInOwedTarget, builtInWorkflows } from '../../src/workflows/builtin';
import { demoSubscriber, startDemo } from '../../src/workflows/demo';
import { seedProject } from '../seed';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function current(): FreshDatabase {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current;
}

beforeAll(async () => {
  fresh.current = await freshDatabase(20);
});

afterAll(async () => {
  await fresh.current?.drop();
});

/** What a test may change about the engine it starts. */
interface EngineSetup {
  readonly database?: Database;
  readonly workflows?: readonly Workflow[];
  readonly slots?: number;
  readonly room?: () => boolean;
}

/**
 * Starts an engine on the test database.
 * @param controller Aborting it stops the engine.
 * @param setup Another database handle, other workflows or another slot count.
 * @returns The running engine.
 */
async function engine(controller: AbortController, setup: EngineSetup = {}): Promise<Engine> {
  const started = await startEngine({
    database: setup.database ?? current().database,
    url: current().applicationURL,
    release: 'test-release',
    workflows: setup.workflows ?? builtInWorkflows(current().database),
    slots: setup.slots ?? 4,
    deliver: builtInDelivery,
    owed: builtInOwedTarget,
    secrets: [],
    signal: controller.signal,
    log: () => undefined,
    retention: async () => ok('forever'),
    ...(setup.room === undefined ? {} : { room: setup.room }),
  });
  if (!started.ok) throw new Error('the engine did not start', { cause: started.error });
  return started.value;
}

/**
 * Starts a demo run.
 * @param holdSeconds How long its remote step holds after the marker.
 * @returns The run id.
 */
async function demo(holdSeconds: number): Promise<RunId> {
  const started = await startDemo(current().database, { holdSeconds, release: 'test-release' });
  if (!started.ok) throw new Error('the demo did not start', { cause: started.error });
  return started.value;
}

/**
 * Checks a one-step test workflow.
 * @param name The workflow's name, unique per test so no other engine claims its runs.
 * @param step Its one step.
 * @returns The checked workflow.
 */
function workflowOf(name: string, step: Step<unknown, unknown>): Workflow {
  const workflow = defineWorkflow({ name, steps: [step] });
  if (!workflow.ok) throw new Error('the test workflow is invalid');
  return workflow.value;
}

/**
 * Starts a run of a test workflow and wakes the engine.
 * @param workflow The workflow.
 * @param input The run's input.
 * @param deadline When the run must be done.
 * @param projectId Its project, a new one when left out.
 * @returns The run id.
 */
async function startRun(
  workflow: Workflow,
  input: JsonValue,
  deadline: Date = new Date(Date.now() + 3_600_000),
  projectId?: ProjectId,
): Promise<RunId> {
  const project = projectId ?? (await seedProject(current().database));
  const created = await transaction(current().database, async (open) => {
    const run = await createRun(open, {
      projectId: project,
      workflow,
      release: 'test-release',
      triggerKey: crypto.randomUUID(),
      title: 'Test run',
      ticket: null,
      requestedBy: null,
      budget: microUsd.parse(1_000_000),
      deadline,
      settings: {},
      input,
      actor: { kind: 'engine', id: 'test' },
    });
    await notifyWake(open);
    return ok(run.runId);
  });
  if (!created.ok) throw new Error('the run did not start', { cause: created.error });
  return created.value;
}

/**
 * Asks to cancel a run, as a member would.
 * @param run The run.
 * @returns The cancel's result.
 */
async function askCancel(run: RunId): Promise<Result<unknown, Problem>> {
  return transaction(current().database, (open) =>
    cancelRun(
      open,
      run,
      { kind: 'member', id: memberId.parse(crypto.randomUUID()) },
      'test-release',
    ),
  );
}

/**
 * The table an insert or an update writes to.
 * @param node The query.
 * @returns The table's name, or undefined for any other query.
 */
function tableOf(node: RootOperationNode): string | undefined {
  if (node.kind === 'InsertQueryNode') return node.into?.table.identifier.name;
  if (node.kind === 'UpdateQueryNode' && node.table !== undefined && TableNode.is(node.table))
    return node.table.table.identifier.name;
  return undefined;
}

/**
 * The test database with a fault: the writes a check picks fail as a lost connection does.
 * @param fails Whether to fail this write, given its kind and table.
 * @returns The database handle with the fault.
 */
function faulty(fails: (kind: string, table: string | undefined) => boolean): Database {
  return current().database.withPlugin({
    transformQuery: (args) => {
      if (fails(args.node.kind, tableOf(args.node)))
        throw new Error('Connection terminated unexpectedly');
      return args.node;
    },
    transformResult: async (args) => args.result,
  });
}

/**
 * Reads a run's events with their times.
 * @param runs The runs.
 * @returns Their events in order.
 */
async function eventsOf(
  runs: readonly RunId[],
): Promise<readonly { readonly type: string; readonly at: Date }[]> {
  return current()
    .database.selectFrom('step_events')
    .select(['type', 'at'])
    .where('run_id', 'in', runs)
    .orderBy('at')
    .execute();
}

/**
 * Runs two runs in each of some projects, on one slot unless the setup says more.
 * @param name The workflow's name, unique per test.
 * @param call What each run's one step does.
 * @param setup The engine's setup.
 * @param count How many projects.
 * @returns The place of the claimed run's project, from 0, in claim order.
 */
async function projectTurns(
  name: string,
  call: RemoteStep<unknown, unknown>['call'],
  setup: EngineSetup,
  count = 2,
): Promise<readonly number[]> {
  const step = defineRemoteStep({
    name: 'work',
    stage: 0,
    kind: 'remote',
    delivery: 'idempotent',
    retry: defaultRetryPolicy,
    input: z.unknown(),
    output: z.unknown(),
    target: () => 'work',
    call,
  });
  const workflow = workflowOf(name, step);
  const seeded = Array.from({ length: count }, () => seedProject(current().database));
  const projects = (await Promise.all(seeded)).toSorted();
  const runs: RunId[] = [];
  for (const project of [...projects, ...projects])
    runs.push(await startRun(workflow, null, undefined, project));
  const controller = new AbortController();
  const running = await engine(controller, { slots: 1, ...setup, workflows: [workflow] });
  await until(
    () => Promise.all(runs.map(statusOf)),
    (statuses) => statuses.every((value) => value === 'succeeded'),
    15_000,
  );
  controller.abort();
  await running.stopped;
  const claims = await current()
    .database.selectFrom('step_events')
    .innerJoin('runs', 'runs.id', 'step_events.run_id')
    .select('runs.project_id')
    .where('step_events.run_id', 'in', runs)
    .where('step_events.type', '=', 'run_claimed')
    .orderBy('step_events.at')
    .execute();
  return claims.map((claim) => projects.findIndex((project) => project === claim.project_id));
}

/**
 * Polls until a query's answer passes a check, or the time runs out.
 * @param read Reads the answer.
 * @param done Whether the answer is the one waited for.
 * @param milliseconds How long to wait at most.
 * @returns The last answer read.
 */
async function until<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  milliseconds: number,
): Promise<T> {
  const deadline = Date.now() + milliseconds;
  const state = { value: await read() };
  while (!done(state.value) && Date.now() < deadline) {
    await pause(100, new AbortController().signal);
    state.value = await read();
  }
  return state.value;
}

/**
 * Reads a run's status.
 * @param run The run.
 * @returns Its status.
 */
async function statusOf(run: RunId): Promise<string> {
  const row = await current()
    .database.selectFrom('runs')
    .select('status')
    .where('id', '=', run)
    .executeTakeFirstOrThrow();
  return row.status;
}

/**
 * Counts a run's demo markers.
 * @param run The run.
 * @returns How many marker rows it has.
 */
async function markers(run: RunId): Promise<number> {
  const rows = await current()
    .database.selectFrom('outbox')
    .select('id')
    .where('subscriber', '=', demoSubscriber)
    .where('run_id', '=', run)
    .execute();
  return rows.length;
}

describe('startEngine', () => {
  test('runs the demo to the end: local step, one marker, a time wait, then succeeded', async () => {
    const controller = new AbortController();
    const running = await engine(controller);
    const run = await demo(0);
    const status = await until(
      () => statusOf(run),
      (value) => value === 'succeeded',
      15_000,
    );
    const events = await current()
      .database.selectFrom('step_events')
      .select('type')
      .where('run_id', '=', run)
      .orderBy('n')
      .execute();
    controller.abort();
    await running.stopped;
    const worker = await current()
      .database.selectFrom('workers')
      .select('stopped_at')
      .where('id', '=', running.workerId)
      .executeTakeFirstOrThrow();
    expect(status).toBe('succeeded');
    expect(await markers(run)).toBe(1);
    expect(events.map((event) => event.type)).toContain('run_woken');
    expect(events.at(-1)?.type).toBe('run_succeeded');
    expect(worker.stopped_at).not.toBeNull();
  });

  test('claims no run while the worker has no room, and claims it once it has', async () => {
    const room = { now: false };
    const controller = new AbortController();
    const running = await engine(controller, { room: () => room.now });
    const run = await demo(0);
    await Bun.sleep(1_500);
    const waited = await statusOf(run);
    room.now = true;
    const status = await until(
      () => statusOf(run),
      (value) => value === 'succeeded',
      15_000,
    );
    controller.abort();
    await running.stopped;
    expect([waited, status]).toEqual(['pending', 'succeeded']);
  });

  test('leaves exactly one marker when a holder lapses between the effect and its settle', async () => {
    const first = new AbortController();
    const lapsing = await engine(first);
    const run = await demo(2);
    await until(
      () => markers(run),
      (count) => count === 1,
      10_000,
    );
    await current()
      .database.updateTable('leases')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('subject_id', '=', run)
      .execute();
    first.abort();
    const second = new AbortController();
    const taking = await engine(second);
    const status = await until(
      () => statusOf(run),
      (value) => value === 'succeeded',
      25_000,
    );
    const events = await current()
      .database.selectFrom('step_events')
      .select('type')
      .where('run_id', '=', run)
      .orderBy('n')
      .execute();
    second.abort();
    await Promise.all([lapsing.stopped, taking.stopped]);
    expect(status).toBe('succeeded');
    expect(await markers(run)).toBe(1);
    expect(
      events.map((event) => event.type).filter((type) => type === 'run_claimed').length,
    ).toBeGreaterThan(1);
    expect(events.map((event) => event.type)).toContain('run_requeued');
  });

  test('cancels a held run before its next step when a member asks while a call is in flight', async () => {
    const controller = new AbortController();
    const running = await engine(controller);
    const run = await demo(9);
    await until(
      () => markers(run),
      (count) => count === 1,
      10_000,
    );
    const asked = await askCancel(run);
    const status = await until(
      () => statusOf(run),
      (value) => value === 'cancelled',
      20_000,
    );
    const steps = await current()
      .database.selectFrom('steps')
      .select(['name', 'status'])
      .where('run_id', '=', run)
      .orderBy('seq')
      .execute();
    controller.abort();
    await running.stopped;
    expect(asked.ok).toBe(true);
    expect(status).toBe('cancelled');
    expect(steps.map((step) => step.status)).toEqual(['succeeded', 'succeeded']);
  });

  test('takes a turn again after the database failed it, without spending the crash budget', async () => {
    const faults = { left: 1 };
    const database = faulty((kind, table) => {
      const fails = kind === 'InsertQueryNode' && table === 'steps' && faults.left > 0;
      faults.left -= fails ? 1 : 0;
      return fails;
    });
    const quick = defineLocalStep({
      name: 'quick',
      stage: 0,
      kind: 'local',
      input: z.unknown(),
      output: z.unknown(),
      run: async () => ok(null),
    });
    const workflow = workflowOf('test.blip', quick);
    const controller = new AbortController();
    const running = await engine(controller, { database, workflows: [workflow] });
    const run = await startRun(workflow, null);
    const status = await until(
      () => statusOf(run),
      (value) => value === 'succeeded',
      10_000,
    );
    const row = await current()
      .database.selectFrom('runs')
      .select('internal_retries')
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    controller.abort();
    await running.stopped;
    expect(faults.left).toBe(0);
    expect(status).toBe('succeeded');
    expect(row.internal_retries).toBe(0);
  });

  test('renews a lease again about a second after a failed renewal', async () => {
    const renewals: number[] = [];
    const database = faulty((kind, table) => {
      const renewal = kind === 'UpdateQueryNode' && table === 'leases';
      renewals.push(...(renewal ? [Date.now()] : []));
      return renewal && renewals.length === 1;
    });
    const slow = defineRemoteStep({
      name: 'slow',
      stage: 0,
      kind: 'remote',
      delivery: 'idempotent',
      retry: defaultRetryPolicy,
      input: z.unknown(),
      output: z.string(),
      target: () => 'slow',
      call: async (_context, _input, _key, signal) => {
        await pause(11_500, signal);
        return ok('done');
      },
    });
    const workflow = workflowOf('test.slow', slow);
    const controller = new AbortController();
    const running = await engine(controller, { database, workflows: [workflow] });
    const run = await startRun(workflow, null);
    const status = await until(
      () => statusOf(run),
      (value) => value === 'succeeded',
      20_000,
    );
    controller.abort();
    await running.stopped;
    expect(status).toBe('succeeded');
    expect(renewals.length).toBeGreaterThanOrEqual(2);
    expect((renewals[1] ?? Number.POSITIVE_INFINITY) - (renewals[0] ?? 0)).toBeLessThan(3_000);
  });

  test('claims the next run as soon as a holder lets go of its slot', async () => {
    const quick = defineLocalStep({
      name: 'quick',
      stage: 0,
      kind: 'local',
      input: z.unknown(),
      output: z.unknown(),
      run: async () => ok(null),
    });
    const workflow = workflowOf('test.quick', quick);
    const runs = [await startRun(workflow, null), await startRun(workflow, null)];
    const controller = new AbortController();
    const running = await engine(controller, { workflows: [workflow], slots: 1 });
    await until(
      () => Promise.all(runs.map(statusOf)),
      (statuses) => statuses.every((value) => value === 'succeeded'),
      10_000,
    );
    const events = await eventsOf(runs);
    controller.abort();
    await running.stopped;
    const claims = events.filter((event) => event.type === 'run_claimed');
    const firstDone = events.find((event) => event.type === 'run_succeeded');
    expect(claims).toHaveLength(2);
    expect((claims[1]?.at.getTime() ?? 0) - (firstDone?.at.getTime() ?? 0)).toBeLessThan(500);
  });

  test('keeps the projects taking turns when a pass finds no free slot', async () => {
    const passes = { count: 0 };
    const sawFullPass: boolean[] = [];
    const turns = await projectTurns(
      'test.turns.full',
      async () => {
        const before = passes.count;
        const count = await until(
          async () => passes.count,
          (value) => value > before,
          5_000,
        );
        sawFullPass.push(count > before);
        return ok(null);
      },
      {
        room: () => {
          passes.count += 1;
          return true;
        },
      },
    );
    expect(sawFullPass).toEqual([true, true, true, true]);
    expect(turns).toEqual([0, 1, 0, 1]);
  });

  test('keeps the projects taking turns when the database fails a claim', async () => {
    const leases = { inserted: 0 };
    const database = faulty((kind, table) => {
      const claim = kind === 'InsertQueryNode' && table === 'leases';
      leases.inserted += claim ? 1 : 0;
      return claim && leases.inserted === 2;
    });
    const turns = await projectTurns('test.turns.failed', async () => ok(null), { database });
    expect(leases.inserted).toBe(5);
    expect(turns).toEqual([0, 1, 0, 1]);
  });

  test('goes on after the last project a pass claimed, not the first', async () => {
    const calls = { count: 0 };
    const turns = await projectTurns(
      'test.turns.last',
      async (_context, _input, _key, signal) => {
        calls.count += 1;
        if (calls.count === 2) await pause(3_000, signal);
        return ok(null);
      },
      { slots: 2 },
      3,
    );
    expect(turns[2]).toBe(2);
  });

  test('cancels instead of requeueing when the process stops after a cancel was asked', async () => {
    const controller = new AbortController();
    const asked: Result<unknown, Problem>[] = [];
    const stopping = defineRemoteStep({
      name: 'stopping',
      stage: 0,
      kind: 'remote',
      delivery: 'idempotent',
      retry: defaultRetryPolicy,
      input: z.unknown(),
      output: z.string(),
      target: () => 'stopping',
      call: async (context) => {
        asked.push(await askCancel(context.runId));
        controller.abort();
        return ok('done');
      },
    });
    const workflow = workflowOf('test.stopping', stopping);
    const running = await engine(controller, { workflows: [workflow] });
    const run = await startRun(workflow, null);
    await running.stopped;
    expect(asked.map((result) => result.ok)).toEqual([true]);
    expect(await statusOf(run)).toBe('cancelled');
  });

  test('hands a run in a long step back on shutdown without failing it, and the next process resumes the step once', async () => {
    const calls: string[] = [];
    const started = Promise.withResolvers<void>();
    const long: RemoteStep<unknown, string> = defineRemoteStep({
      name: 'long',
      stage: 0,
      kind: 'remote',
      delivery: 'idempotent',
      runSeconds: 3600,
      retry: defaultRetryPolicy,
      input: z.unknown(),
      output: z.string(),
      target: () => 'long',
      call: async (_context, _input, key, signal) => {
        calls.push(key);
        if (calls.length > 1) return ok('done');
        started.resolve();
        await new Promise((resolve) => {
          signal.addEventListener('abort', resolve, { once: true });
        });
        return ok('stopped early');
      },
    });
    const workflow = workflowOf('test.shutdown', long);
    const first = new AbortController();
    const stopping = await engine(first, { workflows: [workflow] });
    const run = await startRun(workflow, null);
    await started.promise;
    const asked = Date.now();
    first.abort();
    await stopping.stopped;
    const stoppedWithin = Date.now() - asked;
    const handedBack = await current()
      .database.selectFrom('steps')
      .select(['status', 'attempt', 'output'])
      .where('run_id', '=', run)
      .executeTakeFirstOrThrow();
    const runAfterStop = await statusOf(run);
    const leases = await current()
      .database.selectFrom('leases')
      .select('subject_id')
      .where('subject_id', '=', run)
      .execute();
    const second = new AbortController();
    const resuming = await engine(second, { workflows: [workflow] });
    const status = await until(
      () => statusOf(run),
      (value) => value === 'succeeded',
      10_000,
    );
    const finished = await current()
      .database.selectFrom('steps')
      .select(['status', 'attempt', 'output'])
      .where('run_id', '=', run)
      .execute();
    const types = await current()
      .database.selectFrom('step_events')
      .select('type')
      .where('run_id', '=', run)
      .orderBy('n')
      .execute();
    second.abort();
    await resuming.stopped;
    expect(stoppedWithin).toBeLessThan(5_000);
    expect([runAfterStop, handedBack.status, handedBack.attempt, handedBack.output]).toEqual([
      'pending',
      'running',
      1,
      null,
    ]);
    expect(leases).toEqual([]);
    expect(status).toBe('succeeded');
    expect(finished).toEqual([{ status: 'succeeded', attempt: 1, output: 'done' }]);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toBe(calls[0]);
    expect(types.map((event) => event.type)).not.toContain('step_failed');
    expect(types.map((event) => event.type)).toContain('run_requeued');
  });

  test('refuses the commit of a local step once a cancel was asked, and cancels the run with it', async () => {
    const asked: Result<unknown, Problem>[] = [];
    const asking = defineLocalStep({
      name: 'asking',
      stage: 0,
      kind: 'local',
      input: z.unknown(),
      output: z.unknown(),
      run: async (context) => {
        asked.push(await askCancel(context.runId));
        return ok(null);
      },
    });
    const workflow = workflowOf('test.asking', asking);
    const controller = new AbortController();
    const running = await engine(controller, { workflows: [workflow] });
    const run = await startRun(workflow, null);
    const status = await until(
      () => statusOf(run),
      (value) => value !== 'pending' && value !== 'claimed' && value !== 'running',
      10_000,
    );
    const steps = await current()
      .database.selectFrom('steps')
      .select('status')
      .where('run_id', '=', run)
      .execute();
    controller.abort();
    await running.stopped;
    expect(asked.map((result) => result.ok)).toEqual([true]);
    expect(status).toBe('cancelled');
    expect(steps.map((step) => step.status)).toEqual(['cancelled']);
  });
});

const round = z.strictObject({ round: z.int() });
const findings = z.strictObject({ round: z.int(), findings: z.int() });

/**
 * Checks a review loop: review finds one problem in rounds 0 and 1 and none from round 2, post sends the findings, decide jumps past fix once they are clean, and fix jumps back to review with the next round.
 * @param name The workflow's name, unique per test.
 * @param call What post does with each send.
 * @returns The checked workflow.
 */
function reviewLoop(name: string, call: RemoteStep<unknown, unknown>['call']): Workflow {
  const workflow = defineWorkflow({
    name,
    steps: [
      defineLocalStep({
        name: 'review',
        stage: 0,
        kind: 'local',
        input: round,
        output: findings,
        run: async (_context, input) =>
          ok({ round: input.round, findings: input.round < 2 ? 1 : 0 }),
      }),
      defineRemoteStep({
        name: 'post',
        stage: 0,
        kind: 'remote',
        delivery: 'idempotent',
        retry: defaultRetryPolicy,
        input: findings,
        output: findings,
        target: () => 'issue/1',
        call: async (context, input, key, signal) => {
          const sent = await call(context, input, key, signal);
          return sent.ok ? ok(input) : sent;
        },
      }),
      defineLocalStep({
        name: 'decide',
        stage: 0,
        kind: 'local',
        jumps: ['finish'],
        input: findings,
        output: findings,
        run: async (_context, input) =>
          ok(input.findings === 0 ? new Jump('finish', input) : input),
      }),
      defineLocalStep({
        name: 'fix',
        stage: 0,
        kind: 'local',
        jumps: ['review'],
        input: findings,
        output: round,
        run: async (_context, input) => ok(new Jump('review', { round: input.round + 1 })),
      }),
      defineLocalStep({
        name: 'finish',
        stage: 0,
        kind: 'local',
        input: findings,
        output: findings,
        run: async (_context, input) => ok(input),
      }),
    ],
  });
  if (!workflow.ok) throw new Error('the review loop is invalid', { cause: workflow.error });
  return workflow.value;
}

/** The rows of a review loop that starts at round 0, as name@iteration. */
const threeRounds = [
  'review@0',
  'post@0',
  'decide@0',
  'fix@0',
  'review@1',
  'post@1',
  'decide@1',
  'fix@1',
  'review@2',
  'post@2',
  'decide@2',
  'finish@2',
];

/**
 * Reads a run's step rows in order.
 * @param run The run.
 * @returns Each row as name@iteration, with its call key and output.
 */
async function loopRowsOf(run: RunId) {
  const rows = await current()
    .database.selectFrom('steps')
    .select(['name', 'iteration', 'call_key', 'output'])
    .where('run_id', '=', run)
    .orderBy('seq')
    .execute();
  return rows.map((row) => ({
    step: `${row.name}@${row.iteration}`,
    key: row.call_key,
    output: row.output,
  }));
}

/**
 * Waits until a run finished, or the time runs out.
 * @param run The run.
 * @param milliseconds How long to wait at most.
 * @returns Its last status.
 */
async function finished(run: RunId, milliseconds: number): Promise<string> {
  return until(
    () => statusOf(run),
    (value) => value === 'succeeded' || value === 'failed' || value === 'parked',
    milliseconds,
  );
}

describe('step loops', () => {
  test('runs review, decide and fix in three rounds until the review is clean, with a new call key each round', async () => {
    const keys: string[] = [];
    const workflow = reviewLoop('test.loop-rounds', async (_context, _input, key) => {
      keys.push(key);
      return ok(null);
    });
    const controller = new AbortController();
    const running = await engine(controller, { workflows: [workflow] });
    const run = await startRun(workflow, { round: 0 });
    const status = await finished(run, 15_000);
    const rows = await loopRowsOf(run);
    controller.abort();
    await running.stopped;
    expect(status).toBe('succeeded');
    expect(rows.map((row) => row.step)).toEqual(threeRounds);
    expect(rows.at(-1)?.output).toEqual({ round: 2, findings: 0 });
    expect(new Set(keys).size).toBe(3);
    expect(rows.filter((row) => row.key !== null).map((row) => row.key)).toEqual(keys);
  });

  test('skips the steps between a jump forward and its target, leaving them without a row', async () => {
    const workflow = reviewLoop('test.loop-skip', async () => ok(null));
    const controller = new AbortController();
    const running = await engine(controller, { workflows: [workflow] });
    const run = await startRun(workflow, { round: 2 });
    const status = await finished(run, 15_000);
    const rows = await loopRowsOf(run);
    controller.abort();
    await running.stopped;
    expect(status).toBe('succeeded');
    expect(rows.map((row) => row.step)).toEqual(['review@0', 'post@0', 'decide@0', 'finish@0']);
  });

  test('resumes the crashed iteration once after its holder dies mid-call, never a new one', async () => {
    const keys: string[] = [];
    const gate = Promise.withResolvers<void>();
    const hung = Promise.withResolvers<void>();
    const workflow = reviewLoop('test.loop-crash', async (_context, input, key) => {
      keys.push(key);
      const first = keys.length === 2;
      if (first) hung.resolve();
      if (first) await gate.promise;
      return ok(input);
    });
    const dead = { now: false };
    const first = new AbortController();
    const dying = await engine(first, {
      workflows: [workflow],
      slots: 1,
      database: faulty(() => dead.now),
    });
    const run = await startRun(workflow, { round: 0 });
    await hung.promise;
    dead.now = true;
    await current()
      .database.updateTable('leases')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('subject_id', '=', run)
      .execute();
    const second = new AbortController();
    const taking = await engine(second, { workflows: [workflow] });
    const status = await finished(run, 35_000);
    const rows = await loopRowsOf(run);
    gate.resolve();
    first.abort();
    second.abort();
    await Promise.all([dying.stopped, taking.stopped]);
    expect(status).toBe('succeeded');
    expect(rows.map((row) => row.step)).toEqual(threeRounds);
    expect(keys).toHaveLength(4);
    expect(keys[2]).toBe(keys[1]);
    expect(new Set(keys).size).toBe(3);
  }, 45_000);

  test('parks a stuck decision on a person with no limit past the run deadline, and resumes on the answer', async () => {
    const pass = (name: string) =>
      defineLocalStep({
        name,
        stage: 0,
        kind: 'local',
        input: z.unknown(),
        output: z.unknown(),
        run: async (_context, input) => ok(input),
      });
    const ask = defineWaitStep({
      name: 'ask',
      stage: 0,
      kind: 'wait',
      on: 'person',
      signal: 'answer',
      timeoutSeconds: null,
      input: z.unknown(),
      output: z.unknown(),
    });
    const defined = defineWorkflow({
      name: 'test.loop-person',
      steps: [pass('decide'), ask, pass('finish')],
    });
    if (!defined.ok) throw new Error('the test workflow is invalid');
    const controller = new AbortController();
    const running = await engine(controller, { workflows: [defined.value] });
    const run = await startRun(defined.value, { stuck: true }, new Date(Date.now() + 1_500));
    await until(
      () => statusOf(run),
      (value) => value === 'waiting',
      10_000,
    );
    await pause(3_000, new AbortController().signal);
    const parked = await current()
      .database.selectFrom('runs')
      .select(['status', 'wake_at'])
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    const answered = await transaction(current().database, (open) =>
      sendSignal(open, {
        runId: run,
        name: 'answer',
        dedupeKey: 'answer-1',
        payload: { verdict: 'fix' },
        sender: { kind: 'member', id: 'reviewer' },
        release: 'test-release',
      }),
    );
    const status = await finished(run, 10_000);
    const rows = await loopRowsOf(run);
    controller.abort();
    await running.stopped;
    expect(parked).toEqual({ status: 'waiting', wake_at: null });
    expect(answered.ok).toBe(true);
    expect(status).toBe('succeeded');
    expect(rows.map((row) => row.output)).toEqual([
      { stuck: true },
      { verdict: 'fix' },
      { verdict: 'fix' },
    ]);
  });
});

describe('in-flight runs', () => {
  test('on start, adopts a run an earlier release left behind and runs it to the end', async () => {
    const name = `test.adopt-${crypto.randomUUID().slice(0, 8)}`;
    const step = (stepName: string): Step<unknown, unknown> =>
      defineLocalStep({
        name: stepName,
        stage: 0,
        kind: 'local',
        input: z.unknown(),
        output: z.unknown(),
        run: async () => ok(null),
      });
    const older = defineWorkflow({ name, steps: [step('prepare')] });
    const newer = defineWorkflow({ name, steps: [step('prepare'), step('pace')] });
    if (!older.ok || !newer.ok) throw new Error('the test workflows are invalid');
    const run = await startRun(older.value, {});
    const controller = new AbortController();
    const running = await engine(controller, { workflows: [newer.value] });
    const status = await until(
      () => statusOf(run),
      (value) => value === 'succeeded',
      10_000,
    );
    controller.abort();
    await running.stopped;
    expect(status).toBe('succeeded');
  });

  test('adopts a run an older definition starts while the engine runs, such as a retry of a run from before a deploy', async () => {
    const name = `test.adopt-${crypto.randomUUID().slice(0, 8)}`;
    const step = (stepName: string): Step<unknown, unknown> =>
      defineLocalStep({
        name: stepName,
        stage: 0,
        kind: 'local',
        input: z.unknown(),
        output: z.unknown(),
        run: async () => ok(null),
      });
    const older = defineWorkflow({ name, steps: [step('prepare')] });
    const newer = defineWorkflow({ name, steps: [step('prepare'), step('pace')] });
    if (!older.ok || !newer.ok) throw new Error('the test workflows are invalid');
    const controller = new AbortController();
    const running = await engine(controller, { workflows: [newer.value] });
    const run = await startRun(older.value, {});
    const status = await until(
      () => statusOf(run),
      (value) => value === 'succeeded',
      25_000,
    );
    controller.abort();
    await running.stopped;
    expect(status).toBe('succeeded');
  });
});
