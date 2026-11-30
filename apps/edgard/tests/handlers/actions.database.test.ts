import { routes } from '@edgar/contracts';
import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  createRunsCancel,
  createRunsDelete,
  createRunsRetry,
  createRunsReturn,
  createWritesResend,
} from '../../src/handlers/actions';
import { contextOf, seedProject, seedRun, seedStep } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(async () => {
  await fresh.drop();
});

const dependencies = { database, release: 'test-release' };
const cancel = createRunsCancel(dependencies);
const retry = createRunsRetry(dependencies);
const sendBack = createRunsReturn(dependencies);
const remove = createRunsDelete(dependencies);
const alpha = await seedProject(database, 'alpha');
const beta = await seedProject(database, 'beta');
const operator = await contextOf('operator@example.com', {
  default_role: 'none',
  grants: [{ email: 'operator@example.com', role: 'operator', project: 'alpha' }],
});
const admin = await contextOf('admin@example.com', {
  default_role: 'none',
  grants: [{ email: 'admin@example.com', role: 'admin', project: 'alpha' }],
});
const viewer = await contextOf('viewer@example.com', {
  default_role: 'none',
  grants: [{ email: 'viewer@example.com', role: 'viewer', project: 'alpha' }],
});
const finished = { started_at: new Date(), finished_at: new Date() };
const failedRun = {
  status: 'failed',
  failure: { code: 'error_test' },
  ...finished,
} as const;
await database
  .insertInto('members')
  .values({
    id: '0195f0a0-0000-7000-8000-000000000001',
    identity: 'subject-operator',
    email: 'operator@example.com',
    display_name: 'Operator',
  })
  .execute();

/**
 * Reads a run's state, version and retry columns.
 * @param id The run.
 * @returns The columns.
 */
async function runOf(id: string) {
  return database
    .selectFrom('runs')
    .select(['status', 'event_count', 'retry_of', 'retry_from_stage', 'input'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
}

/**
 * Seeds a run of alpha that went through stage 0 into stage 1 and parked there.
 * @returns The run id.
 */
async function parkedRun(): Promise<string> {
  const run = await seedRun(database, alpha, { status: 'parked', park_reason: 'crash_budget' });
  await seedStep(database, run, {
    name: 'plan',
    seq: 0,
    stage: 0,
    status: 'succeeded',
    ...finished,
  });
  await seedStep(database, run, { name: 'review', seq: 1, stage: 1 });
  return run;
}

describe('runsCancel', () => {
  test('cancels a pending run through the engine and answers its new version', async () => {
    const run = await seedRun(database, alpha);
    const input = routes.runsCancel.input.parse({ runId: run, expectedVersion: 0, reason: 'dup' });
    const done = await cancel(input, operator);
    const after = await runOf(run);
    expect(after.status).toBe('cancelled');
    expect(done).toEqual({ ok: true, value: { runId: run, version: after.event_count } });
    expect(after.event_count).toBeGreaterThan(0);
  });

  test('refuses a stale version, a viewer and a hidden run, leaving each run pending', async () => {
    const run = await seedRun(database, alpha);
    const hidden = await seedRun(database, beta);
    const refused = [
      await cancel(routes.runsCancel.input.parse({ runId: run, expectedVersion: 3 }), operator),
      await cancel(routes.runsCancel.input.parse({ runId: run, expectedVersion: 0 }), viewer),
      await cancel(routes.runsCancel.input.parse({ runId: hidden, expectedVersion: 0 }), operator),
    ];
    expect(refused.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'error_run_stale',
      'error_access_denied',
      'error_run_not_found',
    ]);
    expect([(await runOf(run)).status, (await runOf(hidden)).status]).toEqual([
      'pending',
      'pending',
    ]);
  });
});

describe('runsDelete', () => {
  test('deletes a finished run with its steps, leaving the other runs', async () => {
    const run = await seedRun(database, alpha, failedRun);
    await seedStep(database, run, {
      name: 'plan',
      seq: 0,
      stage: 0,
      status: 'failed',
      ...finished,
    });
    const kept = await seedRun(database, alpha, failedRun);
    const input = routes.runsDelete.input.parse({ runId: run, expectedVersion: 0 });
    expect(await remove(input, admin)).toEqual({ ok: true, value: { runId: run } });
    const left = await database
      .selectFrom('runs')
      .select('id')
      .where('id', 'in', [run, kept])
      .execute();
    const steps = await database
      .selectFrom('steps')
      .select('id')
      .where('run_id', '=', run)
      .execute();
    expect([left.map((row) => row.id), steps.length]).toEqual([[kept], 0]);
  });

  test('refuses a run still going, a stale version, an operator and a hidden run, keeping each run', async () => {
    const going = await seedRun(database, alpha);
    const done = await seedRun(database, alpha, { status: 'cancelled', ...finished });
    const hidden = await seedRun(database, beta, failedRun);
    const refused = [
      await remove(routes.runsDelete.input.parse({ runId: going, expectedVersion: 0 }), admin),
      await remove(routes.runsDelete.input.parse({ runId: done, expectedVersion: 2 }), admin),
      await remove(routes.runsDelete.input.parse({ runId: done, expectedVersion: 0 }), operator),
      await remove(routes.runsDelete.input.parse({ runId: hidden, expectedVersion: 0 }), admin),
    ];
    expect(refused.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'error_run_not_finished',
      'error_run_stale',
      'error_access_denied',
      'error_run_not_found',
    ]);
    const left = await database
      .selectFrom('runs')
      .select('id')
      .where('id', 'in', [going, done, hidden])
      .execute();
    expect(left).toHaveLength(3);
  });

  test('refuses a run whose retry is kept, naming the retry and deleting nothing', async () => {
    const parent = await seedRun(database, alpha, failedRun);
    await seedStep(database, parent, {
      name: 'plan',
      seq: 0,
      stage: 0,
      status: 'failed',
      ...finished,
    });
    const child = await seedRun(database, alpha, { retry_of: parent, retry_from_stage: 0 });
    const refused = await remove(
      routes.runsDelete.input.parse({ runId: parent, expectedVersion: 0 }),
      admin,
    );
    const left = await database
      .selectFrom('runs')
      .select(['id', 'retry_of'])
      .where('id', 'in', [parent, child])
      .orderBy('retry_of', 'desc')
      .execute();
    const steps = await database
      .selectFrom('steps')
      .select('id')
      .where('run_id', '=', parent)
      .execute();
    expect(refused.ok ? 'ok' : refused.error.code).toBe('error_run_delete_has_retries');
    expect(refused.ok ? '' : refused.error.message).toContain(child);
    expect([left, steps.length]).toEqual([
      [
        { id: parent, retry_of: null },
        { id: child, retry_of: parent },
      ],
      1,
    ]);
  });

  test('deletes a whole retry chain from its last retry back to its first run', async () => {
    const parent = await seedRun(database, alpha, failedRun);
    const child = await seedRun(database, alpha, {
      ...failedRun,
      retry_of: parent,
      retry_from_stage: 0,
    });
    const deleted = [
      await remove(routes.runsDelete.input.parse({ runId: child, expectedVersion: 0 }), admin),
      await remove(routes.runsDelete.input.parse({ runId: parent, expectedVersion: 0 }), admin),
    ];
    const left = await database
      .selectFrom('runs')
      .select('id')
      .where('id', 'in', [parent, child])
      .execute();
    expect(deleted.map((result) => result.ok)).toEqual([true, true]);
    expect(left).toHaveLength(0);
  });
});

describe('runsReturn', () => {
  test('sends a parked run back to a stage it reached, without shipping or failing it', async () => {
    const run = await parkedRun();
    const input = routes.runsReturn.input.parse({ runId: run, expectedVersion: 0, toStage: 1 });
    const done = await sendBack(input, operator);
    const after = await runOf(run);
    expect(done).toEqual({ ok: true, value: { runId: run, version: after.event_count } });
    expect(after.status).toBe('pending');
  });

  test('refuses a running run with the engine code', async () => {
    const run = await seedRun(database, alpha, {
      status: 'running',
      ...finished,
      finished_at: null,
    });
    const input = routes.runsReturn.input.parse({ runId: run, expectedVersion: 0, toStage: 1 });
    const refused = await sendBack(input, operator);
    expect(refused.ok ? 'ok' : refused.error.code).toBe('error_run_not_parked');
  });
});

describe('runsRetry', () => {
  test('starts a cancelled run again from a stage, once for repeats of the same retry', async () => {
    const run = await parkedRun();
    await database
      .updateTable('steps')
      .set({ input: JSON.stringify({ plan: 'kept' }) })
      .where('run_id', '=', run)
      .where('name', '=', 'review')
      .execute();
    await database
      .updateTable('runs')
      .set({ status: 'cancelled', park_reason: null, finished_at: new Date() })
      .where('id', '=', run)
      .execute();
    const input = routes.runsRetry.input.parse({ runId: run, expectedVersion: 0, fromStage: 2 });
    const first = await retry(input, operator);
    const again = await retry(input, operator);
    const fromStart = await retry(
      routes.runsRetry.input.parse({ runId: run, expectedVersion: 0 }),
      operator,
    );
    const created = first.ok ? first.value.runId : '';
    expect(again).toEqual(first);
    expect(fromStart.ok ? fromStart.value.runId : created).not.toBe(created);
    expect(created).not.toBe(run);
    expect(await runOf(created)).toMatchObject({
      status: 'pending',
      retry_of: run,
      retry_from_stage: 1,
      input: { plan: 'kept' },
    });
  });

  test('starts a retry from the start with the input of the run that began there, when the run retried is itself a retry from a later stage', async () => {
    const first = await seedRun(database, alpha, {
      status: 'cancelled',
      input: { item: 'card' },
      ...finished,
    });
    const later = await seedRun(database, alpha, {
      status: 'cancelled',
      input: { plan: 'frozen' },
      ...finished,
    });
    await database
      .updateTable('runs')
      .set({ retry_of: first, retry_from_stage: 3 })
      .where('id', '=', later)
      .execute();
    const started = await retry(
      routes.runsRetry.input.parse({ runId: later, expectedVersion: 0 }),
      operator,
    );
    const unreached = await retry(
      routes.runsRetry.input.parse({ runId: later, expectedVersion: 0, fromStage: 2 }),
      operator,
    );
    expect(await runOf(started.ok ? started.value.runId : '')).toMatchObject({
      retry_of: later,
      retry_from_stage: 0,
      input: { item: 'card' },
    });
    expect(unreached.ok ? 'ok' : unreached.error.code).toBe('error_run_stage_unreached');
  });

  test('keeps a retried Chat answer out of the run list, as its first run was', async () => {
    const answer = await seedRun(database, alpha, {
      status: 'cancelled',
      trigger_key: 'answer:ui:m-retry',
      ...finished,
    });
    const started = await retry(
      routes.runsRetry.input.parse({ runId: answer, expectedVersion: 0 }),
      operator,
    );
    const created = started.ok ? started.value.runId : '';
    const row = await database
      .selectFrom('runs')
      .select('trigger_key')
      .where('id', '=', created)
      .executeTakeFirstOrThrow();
    expect(row.trigger_key).toBe(`answer:ui:retry:${answer}:0:0`);
  });

  test('leaves a parked run alone, and refuses a stage the run never reached', async () => {
    const parked = await parkedRun();
    const cancelled = await seedRun(database, alpha, { status: 'cancelled', ...finished });
    const refused = [
      await retry(routes.runsRetry.input.parse({ runId: parked, expectedVersion: 0 }), operator),
      await retry(
        routes.runsRetry.input.parse({ runId: cancelled, expectedVersion: 0, fromStage: 3 }),
        operator,
      ),
    ];
    expect(refused.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'error_run_not_retryable',
      'error_run_stage_unreached',
    ]);
    expect((await runOf(parked)).status).toBe('parked');
  });

  test('refuses a stage the run first entered by a jump, whose first step there is not the one a retry starts with', async () => {
    const run = await seedRun(database, alpha, { status: 'cancelled', ...finished });
    await seedStep(database, run, {
      name: 'seen',
      seq: 0,
      stage: 0,
      status: 'succeeded',
      ...finished,
    });
    await seedStep(database, run, {
      name: 'unblocked',
      seq: 1,
      stage: 1,
      kind: 'local',
      status: 'succeeded',
      ...finished,
    });
    await seedStep(database, run, {
      name: 'ended',
      seq: 2,
      stage: 3,
      status: 'cancelled',
      ...finished,
    });
    await database
      .updateTable('steps')
      .set({ jump_to: 'ended' })
      .where('run_id', '=', run)
      .where('name', '=', 'unblocked')
      .execute();
    const refused = await retry(
      routes.runsRetry.input.parse({ runId: run, expectedVersion: 0, fromStage: 4 }),
      operator,
    );
    const started = await retry(
      routes.runsRetry.input.parse({ runId: run, expectedVersion: 0, fromStage: 2 }),
      operator,
    );
    expect(refused.ok ? 'ok' : refused.error.code).toBe('error_run_stage_unreached');
    expect(started.ok).toBe(true);
  });
});

describe('writesResend', () => {
  const resend = createWritesResend(dependencies);

  /**
   * Seeds a failed comment write of a run.
   * @param run The run, or null for a write of no run.
   * @returns The write's id.
   */
  async function failedWrite(run: string | null): Promise<string> {
    const row = await database
      .insertInto('owed_writes')
      .values({
        extension: 'github',
        target: `octo/example#${Math.floor(Math.random() * 1_000_000)}`,
        slot: 'comment:opened',
        desired: jsonb('Opened.'),
        run_id: run,
        status: 'failed',
        attempts: 1,
        last_failure: jsonb({ code: null, kind: 'not_found', message: null }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  /**
   * Reads a write's status, attempts and whether it may have landed.
   * @param id The write.
   * @returns The columns.
   */
  async function writeOf(id: string) {
    return database
      .selectFrom('owed_writes')
      .select(['status', 'attempts', 'possibly_sent', 'version'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  }

  test('owes a failed write again under its id and version, marked to be read back first; a repeat finds it owed', async () => {
    const write = await failedWrite(
      await seedRun(database, alpha, { status: 'cancelled', ...finished }),
    );
    const input = routes.writesResend.input.parse({ writeId: write });
    expect(await resend(input, operator)).toEqual({
      ok: true,
      value: { writeId: write, status: 'owed' },
    });
    expect(await writeOf(write)).toEqual({
      status: 'owed',
      attempts: 0,
      possibly_sent: true,
      version: 1,
    });
    expect(await resend(input, operator)).toEqual({
      ok: true,
      value: { writeId: write, status: 'owed' },
    });
  });

  test('refuses a viewer, a write in a project the member cannot see, a write of no run and an unknown id', async () => {
    const own = await failedWrite(
      await seedRun(database, alpha, { status: 'cancelled', ...finished }),
    );
    const hidden = await failedWrite(
      await seedRun(database, beta, { status: 'cancelled', ...finished }),
    );
    const loose = await failedWrite(null);
    const ask = (writeId: string) => routes.writesResend.input.parse({ writeId });
    expect(await resend(ask(own), viewer)).toMatchObject({
      ok: false,
      error: { code: 'error_access_denied' },
    });
    expect(await resend(ask(hidden), operator)).toMatchObject({
      ok: false,
      error: { code: 'error_write_not_found' },
    });
    expect(await resend(ask(loose), operator)).toMatchObject({
      ok: false,
      error: { code: 'error_access_denied' },
    });
    expect(await resend(ask(crypto.randomUUID()), operator)).toMatchObject({
      ok: false,
      error: { code: 'error_write_not_found' },
    });
    expect((await writeOf(own)).status).toBe('failed');
    expect((await writeOf(hidden)).status).toBe('failed');
    expect((await writeOf(loose)).status).toBe('failed');
  });
});
