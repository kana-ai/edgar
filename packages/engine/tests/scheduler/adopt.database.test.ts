import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, type RunId } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { z } from 'zod';
import { adoptRuns, unknownWorkflowRuns } from '../../src/scheduler/adopt';
import {
  defineLocalStep,
  defineWaitStep,
  defineWorkflow,
  type Step,
  type Workflow,
} from '../../src/steps/define';
import { claimRuns } from '../../src/store/claim';
import { allowCard, pauseWork, resumeWork } from '../../src/store/pause';
import { sendSignal } from '../../src/store/signals';
import {
  endedNotice,
  placeRun,
  release,
  seedCardThread,
  seedProject,
  seedRun,
  seedStep,
  seedWorker,
  toldOf,
} from '../seed';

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
  fresh.current = await freshDatabase(6);
});

afterAll(async () => {
  await fresh.current?.drop();
});

const prepare = defineLocalStep({
  name: 'prepare',
  stage: 0,
  kind: 'local',
  input: z.unknown(),
  output: z.unknown(),
  run: async () => ok(null),
});

const merge = defineWaitStep({
  name: 'merge',
  stage: 0,
  kind: 'wait',
  on: 'signal',
  input: z.unknown(),
  output: z.unknown(),
  timeoutSeconds: 3600,
});

const pace = defineLocalStep({
  name: 'pace',
  stage: 0,
  kind: 'local',
  input: z.unknown(),
  output: z.unknown(),
  run: async () => ok(null),
});

/**
 * A checked definition under a name of its own, so each test sees only its runs.
 * @param steps Its steps.
 * @returns The workflow.
 */
function flow(steps: readonly Step<unknown, unknown>[]): Workflow {
  const defined = defineWorkflow({
    name: `test.adopt-${crypto.randomUUID().slice(0, 8)}`,
    steps,
  });
  if (!defined.ok) throw new Error('the test workflow is invalid');
  return defined.value;
}

/**
 * Seeds a run of a workflow under the fingerprint of an older definition, waiting in its merge step for the merge signal.
 * @param workflow The workflow the run belongs to.
 * @returns The run.
 */
async function waitingRun(workflow: Workflow): Promise<RunId> {
  const run = await seedRun(database(), await seedProject(database()));
  await seedStep(database(), { run_id: run, name: 'merge', kind: 'wait', status: 'waiting' });
  await placeRun(database(), run, 'running');
  await database()
    .updateTable('runs')
    .set({
      workflow: workflow.name,
      workflow_fingerprint: 'older',
      status: 'waiting',
      waiting_on: 'signal',
      wait_signal: 'merge',
      wake_at: sql<Date>`now() + interval '1 day'`,
    })
    .where('id', '=', run)
    .execute();
  return run;
}

/**
 * Reads the state of runs that adoption may change.
 * @param runs The runs.
 * @returns Each run's status, fingerprint, epoch and journal length, in the given order.
 */
async function states(runs: readonly RunId[]): Promise<readonly unknown[]> {
  const rows = await database()
    .selectFrom('runs')
    .select(['id', 'status', 'workflow_fingerprint', 'epoch', 'event_count'])
    .where('id', 'in', runs)
    .execute();
  return runs.map((run) => rows.find((row) => row.id === run));
}

/**
 * The journal of a run, oldest first.
 * @param run The run.
 * @returns Each line's type and data.
 */
async function journal(run: RunId): Promise<readonly { type: string; data: unknown }[]> {
  return database()
    .selectFrom('step_events')
    .select(['type', 'data'])
    .where('run_id', '=', run)
    .orderBy('n')
    .execute();
}

describe('adoptRuns', () => {
  test('adopts a compatible waiting run into the new fingerprint, and the run is claimable once woken', async () => {
    const current = flow([prepare, merge, pace]);
    const run = await waitingRun(current);
    const tally = await adoptRuns(database(), { release, workflows: [current] });
    await transaction(database(), (open) =>
      sendSignal(open, {
        runId: run,
        name: 'merge',
        dedupeKey: 'merged',
        payload: {},
        sender: { kind: 'feeder', id: 'test' },
        release,
      }),
    );
    const claimed = await transaction(database(), async (open) =>
      ok(
        await claimRuns(open, {
          workerId: await seedWorker(database()),
          free: 10,
          after: null,
          workflows: [current],
          release,
        }),
      ),
    );
    expect(tally).toEqual({ ok: true, value: { adopted: 1, failed: 0 } });
    expect((await journal(run)).find((line) => line.type === 'run_resumed')?.data).toEqual({
      adopted: { from: 'older', to: current.fingerprint },
    });
    expect(claimed.ok && claimed.value.map((held) => held.fence.runId)).toEqual([run]);
  });

  test('closes at once a person wait the new definition closes on adoption: the run is queued again with the step done and no answer, under the new fingerprint', async () => {
    const asked = defineWaitStep({
      name: 'merge',
      stage: 0,
      kind: 'wait',
      on: 'person',
      input: z.unknown(),
      output: z.unknown(),
      timeoutSeconds: null,
      closesOnAdoption: true,
    });
    const current = flow([prepare, asked, pace]);
    const run = await waitingRun(current);
    await database()
      .updateTable('runs')
      .set({ waiting_on: 'person', wake_at: null })
      .where('id', '=', run)
      .execute();
    const tally = await adoptRuns(database(), { release, workflows: [current] });
    const after = await database()
      .selectFrom('runs')
      .select(['status', 'workflow_fingerprint', 'waiting_on', 'wait_signal'])
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    const step = await database()
      .selectFrom('steps')
      .select(['status', 'output'])
      .where('run_id', '=', run)
      .executeTakeFirstOrThrow();
    expect(tally).toEqual({ ok: true, value: { adopted: 1, failed: 0 } });
    expect(after).toEqual({
      status: 'pending',
      workflow_fingerprint: current.fingerprint,
      waiting_on: null,
      wait_signal: null,
    });
    expect(step).toEqual({ status: 'succeeded', output: null });
  });

  test('leaves a person wait the new definition closes on adoption as it is while new work is paused, and closes it on the first pass after the pause ends', async () => {
    const asked = defineWaitStep({
      name: 'merge',
      stage: 0,
      kind: 'wait',
      on: 'person',
      input: z.unknown(),
      output: z.unknown(),
      timeoutSeconds: null,
      closesOnAdoption: true,
    });
    const current = flow([prepare, asked, pace]);
    const run = await waitingRun(current);
    await database()
      .updateTable('runs')
      .set({ waiting_on: 'person', wake_at: null })
      .where('id', '=', run)
      .execute();
    const [before] = await states([run]);
    const paused = await transaction(database(), (open) => pauseWork(open, null, 'test'));
    expect(paused.ok).toBe(true);
    const held = await adoptRuns(database(), { release, workflows: [current] });
    const [during] = await states([run]);
    const resumed = await transaction(database(), (open) => resumeWork(open, null));
    expect(resumed.ok).toBe(true);
    const lifted = await adoptRuns(database(), { release, workflows: [current] });
    const after = await database()
      .selectFrom('runs')
      .select(['status', 'workflow_fingerprint'])
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    expect(held).toEqual({ ok: true, value: { adopted: 0, failed: 0 } });
    expect(during).toEqual(before);
    expect(lifted).toEqual({ ok: true, value: { adopted: 1, failed: 0 } });
    expect(after).toEqual({ status: 'pending', workflow_fingerprint: current.fingerprint });
  });

  test('closes the person wait of each card a pause allows, and leaves the wait of another card as it is', async () => {
    const asked = defineWaitStep({
      name: 'merge',
      stage: 0,
      kind: 'wait',
      on: 'person',
      input: z.unknown(),
      output: z.unknown(),
      timeoutSeconds: null,
      closesOnAdoption: true,
    });
    const current = flow([prepare, asked, pace]);
    const allowed = await waitingRun(current);
    const also = await waitingRun(current);
    const other = await waitingRun(current);
    for (const run of [allowed, also, other])
      await database()
        .updateTable('runs')
        .set({ waiting_on: 'person', wake_at: null, ticket: `card-${crypto.randomUUID()}` })
        .where('id', '=', run)
        .execute();
    await transaction(database(), (open) => pauseWork(open, null, 'test'));
    const allowing = await transaction(database(), (open) => allowCard(open, null, allowed));
    const allowingAlso = await transaction(database(), (open) => allowCard(open, null, also));
    const tally = await adoptRuns(database(), { release, workflows: [current] });
    const after = await database()
      .selectFrom('runs')
      .select(['id', 'status', 'workflow_fingerprint'])
      .where('id', 'in', [allowed, also, other])
      .execute();
    await transaction(database(), (open) => resumeWork(open, null));
    expect([allowing.ok, allowingAlso.ok]).toEqual([true, true]);
    expect(tally).toEqual({ ok: true, value: { adopted: 2, failed: 0 } });
    for (const run of [allowed, also])
      expect(after.find((row) => row.id === run)).toEqual({
        id: run,
        status: 'pending',
        workflow_fingerprint: current.fingerprint,
      });
    expect(after.find((row) => row.id === other)).toEqual({
      id: other,
      status: 'waiting',
      workflow_fingerprint: 'older',
    });
  });

  test('adopts a run waiting on a signal while new work is paused, since adopting it starts nothing', async () => {
    const current = flow([prepare, merge, pace]);
    const run = await waitingRun(current);
    const paused = await transaction(database(), (open) => pauseWork(open, null, 'test'));
    expect(paused.ok).toBe(true);
    const tally = await adoptRuns(database(), { release, workflows: [current] });
    const resumed = await transaction(database(), (open) => resumeWork(open, null));
    expect(resumed.ok).toBe(true);
    const after = await database()
      .selectFrom('runs')
      .select(['status', 'workflow_fingerprint'])
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    expect(tally).toEqual({ ok: true, value: { adopted: 1, failed: 0 } });
    expect(after).toEqual({ status: 'waiting', workflow_fingerprint: current.fingerprint });
  });

  test('leaves a wait the new definition closes on adoption to take an answer a person already gave: the run is queued again with the step still waiting and the answer kept', async () => {
    const asked = defineWaitStep({
      name: 'merge',
      stage: 0,
      kind: 'wait',
      on: 'person',
      input: z.unknown(),
      output: z.unknown(),
      timeoutSeconds: null,
      closesOnAdoption: true,
    });
    const current = flow([prepare, asked, pace]);
    const run = await waitingRun(current);
    await database()
      .updateTable('runs')
      .set({ waiting_on: 'person', wake_at: null })
      .where('id', '=', run)
      .execute();
    await database()
      .insertInto('signals')
      .values({
        run_id: run,
        name: 'merge',
        dedupe_key: 'stop',
        payload: { answer: 'stop' },
        sent_by: 'test',
        status: 'kept',
      })
      .execute();
    const tally = await adoptRuns(database(), { release, workflows: [current] });
    const after = await database()
      .selectFrom('runs')
      .select(['status', 'workflow_fingerprint', 'waiting_on', 'wait_signal'])
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    const step = await database()
      .selectFrom('steps')
      .select(['status', 'output'])
      .where('run_id', '=', run)
      .executeTakeFirstOrThrow();
    const signal = await database()
      .selectFrom('signals')
      .select('status')
      .where('run_id', '=', run)
      .executeTakeFirstOrThrow();
    expect(tally).toEqual({ ok: true, value: { adopted: 1, failed: 0 } });
    expect(after).toEqual({
      status: 'pending',
      workflow_fingerprint: current.fingerprint,
      waiting_on: null,
      wait_signal: null,
    });
    expect(step).toEqual({ status: 'waiting', output: null });
    expect(signal).toEqual({ status: 'kept' });
  });

  test('closes the very step a run waits in when a later row of the run is still unfinished', async () => {
    const asked = defineWaitStep({
      name: 'merge',
      stage: 0,
      kind: 'wait',
      on: 'person',
      input: z.unknown(),
      output: z.unknown(),
      timeoutSeconds: null,
      closesOnAdoption: true,
    });
    const current = flow([prepare, asked, pace]);
    const run = await waitingRun(current);
    await seedStep(database(), {
      run_id: run,
      name: 'pace',
      kind: 'local',
      status: 'pending',
      seq: 1,
    });
    await database()
      .updateTable('runs')
      .set({ waiting_on: 'person', wake_at: null })
      .where('id', '=', run)
      .execute();
    const tally = await adoptRuns(database(), { release, workflows: [current] });
    const steps = await database()
      .selectFrom('steps')
      .select(['name', 'status'])
      .where('run_id', '=', run)
      .orderBy('seq')
      .execute();
    expect(tally).toEqual({ ok: true, value: { adopted: 1, failed: 0 } });
    expect(steps).toEqual([
      { name: 'merge', status: 'succeeded' },
      { name: 'pace', status: 'pending' },
    ]);
  });

  test('fails a waiting run and a parked run whose steps changed, with the plain reason', async () => {
    const current = flow([prepare, pace]);
    const waiting = await waitingRun(current);
    const parked = await seedRun(database(), await seedProject(database()));
    await seedStep(database(), {
      run_id: parked,
      name: 'triage',
      kind: 'agent',
      status: 'unknown',
    });
    await placeRun(database(), parked, 'running');
    await database()
      .updateTable('runs')
      .set({
        workflow: current.name,
        workflow_fingerprint: 'older',
        status: 'parked',
        park_reason: 'crash_budget',
      })
      .where('id', '=', parked)
      .execute();
    const tally = await adoptRuns(database(), { release, workflows: [current] });
    const runs = await database()
      .selectFrom('runs')
      .select(['status', 'park_reason', 'waiting_on', 'failure'])
      .where('id', 'in', [waiting, parked])
      .execute();
    const steps = await database()
      .selectFrom('steps')
      .select('status')
      .where('run_id', 'in', [waiting, parked])
      .execute();
    expect(tally).toEqual({ ok: true, value: { adopted: 0, failed: 2 } });
    const failed = {
      status: 'failed',
      park_reason: null,
      waiting_on: null,
      failure: {
        code: 'error_run_workflow_changed',
        message:
          'Edgar was updated while this run was in flight and its steps changed; retry it to start again from its last stage.',
      },
    };
    expect(runs).toMatchObject([failed, failed]);
    expect(steps.map((step) => step.status)).toEqual(['cancelled', 'cancelled']);
    expect((await journal(waiting)).at(-1)?.type).toBe('run_failed');
  });

  test('tells the card and the thread once when it fails a run whose steps changed, and a second pass tells nothing more', async () => {
    const current = flow([prepare, pace]);
    const waiting = await waitingRun(current);
    await seedCardThread(database(), waiting);
    await adoptRuns(database(), { release, workflows: [current] });
    await adoptRuns(database(), { release, workflows: [current] });
    expect(await toldOf(database(), waiting)).toEqual({
      comments: [1],
      notices: [endedNotice(waiting, 'failed')],
    });
  });

  test('adopts only runs this release, an older one or a gone newer one set, and leaves runs a running newer or unknown release set alone', async () => {
    const current = flow([prepare, merge, pace]);
    const suffix = crypto.randomUUID().slice(0, 8);
    const [older, newer, unknown] = [`older-${suffix}`, `newer-${suffix}`, `unknown-${suffix}`];
    const gone = `gone-${suffix}`;
    await database()
      .insertInto('workers')
      .values([
        { release: older, pid: 1, slots: 1, started_at: sql<Date>`now() - interval '2 hours'` },
        { release, pid: 1, slots: 1, started_at: sql<Date>`now() - interval '1 hour'` },
        { release: newer, pid: 1, slots: 1, started_at: sql<Date>`now()` },
        {
          release: gone,
          pid: 1,
          slots: 1,
          started_at: sql<Date>`now()`,
          stopped_at: sql<Date>`now()`,
        },
      ])
      .execute();
    const [fromOlder, fromGone, fromNewer, fromUnknown, takenByNewer] = [
      await waitingRun(current),
      await waitingRun(current),
      await waitingRun(current),
      await waitingRun(current),
      await waitingRun(current),
    ];
    const setter = new Map([
      [fromOlder, older],
      [fromGone, gone],
      [fromNewer, newer],
      [fromUnknown, unknown],
      [takenByNewer, older],
    ]);
    for (const [run, by] of setter)
      await database().updateTable('runs').set({ release: by }).where('id', '=', run).execute();
    await database()
      .insertInto('step_events')
      .values({
        run_id: takenByNewer,
        n: 1000,
        epoch: 0,
        type: 'run_resumed',
        actor_kind: 'engine',
        actor_id: 'adopter',
        release: newer,
        data: JSON.stringify({ adopted: { from: 'first', to: 'older' } }),
      })
      .execute();
    const before = await states([fromNewer, fromUnknown, takenByNewer]);
    const tally = await adoptRuns(database(), { release, workflows: [current] });
    expect(tally).toEqual({ ok: true, value: { adopted: 2, failed: 0 } });
    expect(await states([fromOlder, fromGone])).toMatchObject([
      { workflow_fingerprint: current.fingerprint },
      { workflow_fingerprint: current.fingerprint },
    ]);
    expect(await states([fromNewer, fromUnknown, takenByNewer])).toEqual(before);
  });

  test('leaves runs of the current fingerprint, finished runs and claimed runs alone', async () => {
    const current = flow([prepare, pace]);
    const project = await seedProject(database());
    const fit = await seedRun(database(), project);
    const done = await seedRun(database(), project);
    const held = await seedRun(database(), project);
    await database()
      .updateTable('runs')
      .set({ workflow: current.name, workflow_fingerprint: current.fingerprint })
      .where('id', '=', fit)
      .execute();
    await placeRun(database(), done, 'running');
    await database()
      .updateTable('runs')
      .set({
        workflow: current.name,
        workflow_fingerprint: 'older',
        status: 'succeeded',
        finished_at: sql<Date>`now()`,
      })
      .where('id', '=', done)
      .execute();
    await database()
      .updateTable('runs')
      .set({ workflow: current.name, workflow_fingerprint: 'older', status: 'claimed' })
      .where('id', '=', held)
      .execute();
    const before = await states([fit, done, held]);
    const tally = await adoptRuns(database(), { release, workflows: [current] });
    expect(tally).toEqual({ ok: true, value: { adopted: 0, failed: 0 } });
    expect(await states([fit, done, held])).toEqual(before);
  });

  test('adopts a run once when two passes reach it at the same time', async () => {
    const current = flow([prepare, merge, pace]);
    const run = await waitingRun(current);
    const blocker = Promise.withResolvers<void>();
    const locked = Promise.withResolvers<void>();
    const holding = database()
      .transaction()
      .execute(async (open) => {
        await sql`SELECT id FROM runs WHERE id = ${run} FOR UPDATE`.execute(open);
        locked.resolve();
        await blocker.promise;
      });
    await locked.promise;
    const passes = Promise.all([
      adoptRuns(database(), { release, workflows: [current] }),
      adoptRuns(database(), { release, workflows: [current] }),
    ]);
    for (let waiting = 0; waiting < 2;) {
      await Bun.sleep(20);
      const row = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`.execute(database());
      waiting = row.rows[0]?.n ?? 0;
    }
    blocker.resolve();
    await holding;
    const tallies = await passes;
    const adopted = tallies.map((tally) => (tally.ok ? tally.value.adopted : -1));
    const resumed = (await journal(run)).filter((line) => line.type === 'run_resumed');
    expect(adopted.toSorted((left, right) => left - right)).toEqual([0, 1]);
    expect(resumed).toHaveLength(1);
  });
});

describe('unknownWorkflowRuns', () => {
  test('lists the unfinished runs whose workflow no loaded workflow has, by workflow', async () => {
    const project = await seedProject(database());
    const gone = await seedRun(database(), project);
    const known = await seedRun(database(), project);
    const finished = await seedRun(database(), project);
    const { workflow } = await database()
      .selectFrom('runs')
      .select('workflow')
      .where('id', '=', known)
      .executeTakeFirstOrThrow();
    await database()
      .updateTable('runs')
      .set({ workflow: 'card.gone' })
      .where('id', 'in', [gone, finished])
      .execute();
    await placeRun(database(), finished, 'succeeded');
    const listed = await unknownWorkflowRuns(database(), [workflow]);
    if (!listed.ok) throw new Error('the read failed', { cause: listed.error });
    expect(listed.value.filter((group) => group.workflow === 'card.gone')).toEqual([
      { workflow: 'card.gone', count: 1, runs: [gone] },
    ]);
    expect(listed.value.some((group) => group.workflow === workflow)).toBe(false);
  });
});
