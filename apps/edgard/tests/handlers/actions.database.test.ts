import { AccessSection } from '@edgar/configuration';
import { cardWorkflow, pullReviewWorkflow } from '@edgar/extension-workflows';
import { routes } from '@edgar/contracts';
import {
  err,
  feedPosition,
  ok,
  upstreamId,
  type Assignee,
  type Feeder,
  type ProviderError,
} from '@edgar/core';
import { jsonb, type JsonValue } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  createRunsCancel,
  createRunsDelete,
  createRunsReplay,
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
const mounts = [
  { mountId: 'forge', definition: { name: 'github' } },
  { mountId: 'board', definition: { name: 'linear' } },
];
const cancel = createRunsCancel(dependencies);
const retry = createRunsRetry({
  ...dependencies,
  mounts,
  access: AccessSection.parse({}),
  feeders: new Map(),
});
const sendBack = createRunsReturn(dependencies);
const remove = createRunsDelete(dependencies);
const replay = createRunsReplay(dependencies);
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

/**
 * The failure of a tracker that did not answer who has a card.
 * @returns The failure.
 */
function trackerDown(): ProviderError {
  return {
    code: 'error_tracker_unavailable',
    kind: 'unavailable',
    message: 'The tracker did not answer.',
    fix: 'Try again later.',
    retry: 'temporary',
    progress: 'sent_without_answer',
    provider: 'tracker',
    operation: 'assignees',
    vendorCode: '503',
    target: undefined,
    cause: undefined,
  };
}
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

/**
 * Seeds an unfinished revision of a run, as a comment on its pull request starts one.
 * @param run The run it revises.
 * @returns The revision's id.
 */
async function revisionOf(run: string): Promise<string> {
  return seedRun(database, alpha, {
    workflow: 'card.revise',
    status: 'running',
    trigger_key: `revise:${crypto.randomUUID()}`,
    input: { runId: run },
  });
}

/**
 * Seeds a review that holds the claim on a run's branch, as its claim step leaves it.
 * @param run The run that opened the pull request.
 * @returns The review's id.
 */
async function claimedBy(run: string): Promise<string> {
  const review = await seedRun(database, alpha, {
    workflow: pullReviewWorkflow,
    status: 'running',
  });
  await database
    .insertInto('signals')
    .values({
      run_id: run,
      name: 'pull.writer',
      dedupe_key: `${review}:1`,
      payload: jsonb({ runId: review }),
      sent_by: 'writer',
    })
    .execute();
  return review;
}

/**
 * Ends a run that was going.
 * @param run The run.
 * @returns Once it succeeded.
 */
async function ended(run: string): Promise<void> {
  await database
    .updateTable('runs')
    .set({ status: 'succeeded', ...finished })
    .where('id', '=', run)
    .execute();
}

/**
 * Seeds a cancelled card.to-pr run of alpha that went through stage 0 into a later stage, the checks unless named.
 * @param fields More of the run's columns.
 * @param reached The first step of the stage it reached, and that stage.
 * @param reached.name The step's name.
 * @param reached.stage The stage.
 * @returns The run id.
 */
async function checkedRun(
  fields: Parameters<typeof seedRun>[2] = {},
  reached: { readonly name: string; readonly stage: number } = { name: 'verify', stage: 4 },
): Promise<string> {
  const run = await seedRun(database, alpha, {
    status: 'cancelled',
    workflow: cardWorkflow,
    ...finished,
    ...fields,
  });
  const done = { status: 'succeeded', ...finished } as const;
  await seedStep(database, run, { name: 'plan', seq: 0, stage: 0, ...done });
  await seedStep(database, run, { ...reached, seq: 1, ...done });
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

  test('keeps a quiet cancel and its reason in the journal, where the ending reads them', async () => {
    const run = await seedRun(database, alpha);
    const input = routes.runsCancel.input.parse({
      runId: run,
      expectedVersion: 0,
      reason: 'old run',
      quiet: true,
    });
    expect((await cancel(input, operator)).ok).toBe(true);
    const entry = await database
      .selectFrom('step_events')
      .select('data')
      .where('run_id', '=', run)
      .where('type', '=', 'run_cancelled')
      .executeTakeFirstOrThrow();
    expect(entry.data).toEqual({ by: operator.scope.key, reason: 'old run', quiet: true });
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

  test('refuses to send a parked run back while a revision of it is unfinished, and sends it back once the revision ended', async () => {
    const run = await parkedRun();
    const revision = await revisionOf(run);
    const input = routes.runsReturn.input.parse({ runId: run, expectedVersion: 0, toStage: 1 });
    const refused = await sendBack(input, operator);
    expect(refused).toMatchObject({
      ok: false,
      error: { code: 'error_run_branch_busy', kind: 'conflict' },
    });
    expect(refused.ok ? '' : refused.error.message).toContain(
      `Run ${revision}, a revision of run ${run}`,
    );
    expect((await runOf(run)).status).toBe('parked');
    await ended(revision);
    expect((await sendBack(input, operator)).ok).toBe(true);
    expect((await runOf(run)).status).toBe('pending');
  });

  test("refuses to send a parked run back while a review holds its branch's claim, names the review, and sends it back once the claim was released", async () => {
    const run = await parkedRun();
    const review = await claimedBy(run);
    const input = routes.runsReturn.input.parse({ runId: run, expectedVersion: 0, toStage: 1 });
    const refused = await sendBack(input, operator);
    expect(refused.ok ? '' : refused.error.message).toContain(
      `Run ${review}, a review of run ${run}`,
    );
    expect((await runOf(run)).status).toBe('parked');
    await database
      .updateTable('signals')
      .set({ status: 'taken' })
      .where('run_id', '=', run)
      .where('name', '=', 'pull.writer')
      .execute();
    expect((await sendBack(input, operator)).ok).toBe(true);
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

describe('runsReplay', () => {
  const card = { trust: 'team', item: { upstreamId: 'ENG-1', title: 'Fix it' }, base: null };
  const pinned = 'c'.repeat(40);

  /**
   * Seeds a finished card.to-pr run of card ENG-1 whose checkout was made at the pinned commit.
   * @param columns The columns that differ.
   * @returns The run id.
   */
  async function cardRun(
    columns: { readonly ticket?: string | null; readonly workflow?: string } = {},
  ) {
    const run = await seedRun(database, alpha, {
      workflow: 'card.to-pr',
      ticket: 'ENG-1',
      status: 'succeeded',
      settings: { mode: 'feeder_team', feed: 'board' },
      input: card,
      ...finished,
      ...columns,
    });
    const slot = { slot: { path: '/slots/one', base: pinned } };
    await seedStep(database, run, {
      name: 'slot',
      seq: 0,
      stage: 2,
      status: 'succeeded',
      output: slot,
      ...finished,
    });
    return run;
  }

  test("starts a new replay each time, of the card's first input at the base the run's checkout was made at, marked in its settings", async () => {
    const run = await cardRun();
    const input = routes.runsReplay.input.parse({ runId: run, expectedVersion: 0 });
    const first = await replay(input, admin);
    const second = await replay(input, admin);
    const created = first.ok ? first.value.runId : '';
    const again = second.ok ? second.value.runId : created;
    expect(created).not.toBe(run);
    expect(again).not.toBe(created);
    const row = await database
      .selectFrom('runs')
      .select(['status', 'workflow', 'ticket', 'retry_of', 'trigger_key', 'settings', 'input'])
      .where('id', '=', created)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      status: 'pending',
      workflow: 'card.to-pr',
      ticket: 'ENG-1',
      retry_of: null,
      settings: { mode: 'feeder_team', feed: 'board', replay: run },
      input: { ...card, base: pinned },
    });
    expect(row.trigger_key.startsWith(`replay:${run}:`)).toBe(true);
  });

  test('refuses a run without a card, a run of another workflow and an operator, starting nothing', async () => {
    const without = await cardRun({ ticket: null });
    const other = await cardRun({ workflow: 'pr.review' });
    const owned = await cardRun();
    const ask = (run: string) => routes.runsReplay.input.parse({ runId: run, expectedVersion: 0 });
    const refused = [
      await replay(ask(without), admin),
      await replay(ask(other), admin),
      await replay(ask(owned), operator),
    ];
    expect(refused.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'error_run_not_replayable',
      'error_run_not_replayable',
      'error_access_denied',
    ]);
    const started = await database
      .selectFrom('runs')
      .select('id')
      .where('trigger_key', 'like', 'replay:%')
      .where(sql<boolean>`settings->>'replay' IN (${without}, ${other}, ${owned})`)
      .execute();
    expect(started).toEqual([]);
  });

  test('refuses a run that made no checkout, rather than replaying it on the branch tip', async () => {
    const run = await seedRun(database, alpha, {
      workflow: 'card.to-pr',
      ticket: 'ENG-1',
      status: 'failed',
      failure: { code: 'error_step_failed' },
      input: card,
      ...finished,
    });
    const refused = await replay(
      routes.runsReplay.input.parse({ runId: run, expectedVersion: 0 }),
      admin,
    );
    expect(refused.ok ? 'ok' : refused.error.code).toBe('error_run_unpinned');
  });

  test('names the first run in a replay of a replay, at the same base', async () => {
    const run = await cardRun();
    const ask = async (of: string) =>
      routes.runsReplay.input.parse({ runId: of, expectedVersion: (await runOf(of)).event_count });
    const first = await replay(await ask(run), admin);
    const created = first.ok ? first.value.runId : run;
    const second = await replay(await ask(created), admin);
    expect(second.ok ? 'ok' : second.error.code).toBe('ok');
    const row = await database
      .selectFrom('runs')
      .select(['settings', 'input'])
      .where('id', '=', second.ok ? second.value.runId : created)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ settings: { replay: run }, input: { base: pinned } });
    expect(second.ok ? second.value.runId : run).not.toBe(created);
  });

  test('lets only an Admin retry a replay, since the retry is a replay too', async () => {
    const run = await cardRun();
    const first = await replay(
      routes.runsReplay.input.parse({ runId: run, expectedVersion: 0 }),
      admin,
    );
    const created = first.ok ? first.value.runId : run;
    await database
      .updateTable('runs')
      .set({ status: 'cancelled', finished_at: new Date() })
      .where('id', '=', created)
      .execute();
    const { event_count: version } = await runOf(created);
    const ask = routes.runsRetry.input.parse({ runId: created, expectedVersion: version });
    const byOperator = await retry(ask, operator);
    const byAdmin = await retry(ask, admin);
    expect(byOperator.ok ? 'ok' : byOperator.error.code).toBe('error_access_denied');
    const retried = await database
      .selectFrom('runs')
      .select(['retry_of', 'settings'])
      .where('id', '=', byAdmin.ok ? byAdmin.value.runId : created)
      .executeTakeFirstOrThrow();
    expect(retried).toMatchObject({ retry_of: created, settings: { replay: run } });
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

  test('refuses a retry while a review that claimed the branch of the run is unfinished, and starts it once the review ended', async () => {
    const run = await checkedRun();
    const review = await claimedBy(run);
    const input = routes.runsRetry.input.parse({ runId: run, expectedVersion: 0, fromStage: 5 });
    expect(await retry(input, operator)).toMatchObject({
      ok: false,
      error: { code: 'error_run_branch_busy', kind: 'conflict' },
    });
    await ended(review);
    expect((await retry(input, operator)).ok).toBe(true);
  });

  test('refuses a retry from the checks while another run of its retry chain has not ended, and starts it once that run ended', async () => {
    const run = await checkedRun();
    const going = await seedRun(database, alpha, {
      workflow: cardWorkflow,
      retry_of: run,
      retry_from_stage: 4,
    });
    const later = routes.runsRetry.input.parse({ runId: run, expectedVersion: 0, fromStage: 5 });
    const refused = await retry(later, operator);
    const fromStart = await retry(
      routes.runsRetry.input.parse({ runId: run, expectedVersion: 0 }),
      operator,
    );
    expect(refused).toMatchObject({
      ok: false,
      error: { code: 'error_run_retry_busy', kind: 'conflict' },
    });
    expect(fromStart.ok).toBe(true);
    await database
      .updateTable('runs')
      .set({ status: 'cancelled', ...finished })
      .where('id', 'in', [going, fromStart.ok ? fromStart.value.runId : going])
      .execute();
    expect((await retry(later, operator)).ok).toBe(true);
  });

  test('starts a retry from a later stage, or one of another workflow from its checks, while another run of its retry chain goes on, since each gets a fresh checkout', async () => {
    const vetted = await checkedRun({}, { name: 'collect', stage: 6 });
    const pulled = await checkedRun({ workflow: pullReviewWorkflow });
    for (const [run, stage, workflow] of [
      [vetted, 6, cardWorkflow],
      [pulled, 4, pullReviewWorkflow],
    ] as const) {
      await seedRun(database, alpha, { workflow, retry_of: run, retry_from_stage: stage });
      const later = routes.runsRetry.input.parse({
        runId: run,
        expectedVersion: 0,
        fromStage: stage + 1,
      });
      expect((await retry(later, operator)).ok).toBe(true);
    }
  });

  test('decides two retries of one retry chain one after the other, so only one starts', async () => {
    const run = await checkedRun();
    const again = await checkedRun({ input: { plan: 'kept' }, retry_of: run, retry_from_stage: 4 });
    const both = await Promise.all(
      [run, again].map((each) =>
        retry(
          routes.runsRetry.input.parse({ runId: each, expectedVersion: 0, fromStage: 5 }),
          operator,
        ),
      ),
    );
    expect(both.map((each) => (each.ok ? 'started' : each.error.code)).toSorted()).toEqual([
      'error_run_retry_busy',
      'started',
    ]);
  });

  test('reaches a retry from the checks of a card run, and not from its review, which the checks always jump to', async () => {
    const run = await seedRun(database, alpha, { status: 'cancelled', ...finished });
    const done = { status: 'succeeded', ...finished } as const;
    await seedStep(database, run, { name: 'implement', seq: 0, stage: 3, ...done });
    await seedStep(database, run, { name: 'verify', seq: 1, stage: 4, ...done });
    await seedStep(database, run, { name: 'checked', seq: 2, stage: 4, kind: 'local', ...done });
    await seedStep(database, run, { name: 'stage-review', seq: 3, stage: 5, ...done });
    await seedStep(database, run, { name: 'round', seq: 4, stage: 5, ...done });
    await seedStep(database, run, { name: 'verify', seq: 5, stage: 4, iteration: 1, ...done });
    await database
      .updateTable('steps')
      .set({ jump_to: 'stage-review' })
      .where('run_id', '=', run)
      .where('seq', '=', 2)
      .execute();
    await database
      .updateTable('steps')
      .set({ input: JSON.stringify({ round: 'latest' }) })
      .where('run_id', '=', run)
      .where('seq', '=', 5)
      .execute();
    const from = (stage: number) =>
      retry(
        routes.runsRetry.input.parse({ runId: run, expectedVersion: 0, fromStage: stage }),
        operator,
      );
    const review = await from(6);
    const checks = await from(5);
    expect(review.ok ? 'started' : review.error.code).toBe('error_run_stage_unreached');
    expect(await runOf(checks.ok ? checks.value.runId : '')).toMatchObject({
      retry_from_stage: 4,
      input: { round: 'latest' },
    });
  });

  test('gives a retry the window its run kept, not one stretched by waits that moved its deadline', async () => {
    const hour = 3_600_000;
    const seeded = async (createdHoursAgo: number, kept: number | null) => {
      const run = await seedRun(database, alpha, {
        status: 'cancelled',
        input: { item: 'card' },
        ...finished,
      });
      await database
        .updateTable('runs')
        .set({
          created_at: new Date(Date.now() - createdHoursAgo * hour),
          deadline_at: new Date(),
          deadline_seconds: kept,
        })
        .where('id', '=', run)
        .execute();
      return run;
    };
    const stretched = await seeded(10, 7200);
    const plain = await seeded(3, null);
    const windowOf = async (run: string) => {
      const retried = await retry(
        routes.runsRetry.input.parse({ runId: run, expectedVersion: 0 }),
        operator,
      );
      const row = await database
        .selectFrom('runs')
        .select('deadline_at')
        .where('id', '=', retried.ok ? retried.value.runId : '')
        .executeTakeFirstOrThrow();
      return Math.round((row.deadline_at.getTime() - Date.now()) / hour);
    };
    expect([await windowOf(stretched), await windowOf(plain)]).toEqual([2, 3]);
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

  test("starts a retry of a filed card's run with the card's title and body once a person edited the card, every other field kept, and keeps the stored text of a card nobody edited", async () => {
    const item = { upstreamId: 'ALERT-7', title: 'Checkout fails', body: 'The log line.' };
    const kept = { ...item, labels: ['bug'], url: 'https://logs.example.com/7' };
    const filed = 'EDGAR is working on this item.';
    await database
      .insertInto('filed_cards')
      .values([
        {
          tracker: 'board',
          card: 'card-edited',
          title: 'Checkout fails on Safari',
          body: 'Only on Safari 18.',
          upstream_version: '2099-01-02T00:00:00.000Z',
          baseline_title: item.title,
          baseline_body: filed,
        },
        {
          tracker: 'board',
          card: 'card-same',
          title: item.title,
          body: filed,
          upstream_version: '2099-01-02T00:00:00.000Z',
          baseline_title: item.title,
          baseline_body: filed,
        },
      ])
      .execute();
    const cardRun = (card: string) =>
      seedRun(database, alpha, {
        ...failedRun,
        settings: { tracker: 'board', card },
        input: { trust: 'team', item: kept },
      });
    const retried = async (run: string) => {
      const started = await retry(
        routes.runsRetry.input.parse({ runId: run, expectedVersion: 0 }),
        operator,
      );
      return (await runOf(started.ok ? started.value.runId : '')).input;
    };
    expect(await retried(await cardRun('card-edited'))).toEqual({
      trust: 'team',
      item: { ...kept, title: 'Checkout fails on Safari', body: 'Only on Safari 18.' },
    });
    expect(await retried(await cardRun('card-same'))).toEqual({ trust: 'team', item: kept });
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

  test('refuses a retry of a card run whose card is not assigned to Edgar now, read through the feeder of its mount, and lets a card with Edgar or one its chain handed to the holder through', async () => {
    const holders = new Map<string, Assignee>([
      ['c-71', { kind: 'person', person: { name: 'Lead', email: 'lead@example.com' } }],
      ['c-72', { kind: 'edgar' }],
      ['c-73', { kind: 'person', person: { name: 'Ana', email: 'ana@example.com' } }],
    ]);
    const feeder: Feeder = {
      poll: async () => ok({ items: [], next: feedPosition.parse('p'), complete: true }),
      assignees: async (ids) =>
        ids.includes(upstreamId.parse('c-74'))
          ? err(trackerDown())
          : ok(
              new Map(
                ids.flatMap((id) => {
                  const held = holders.get(id);
                  return held === undefined ? [] : [[id, held] as const];
                }),
              ),
            ),
    };
    const reading = createRunsRetry({
      ...dependencies,
      mounts,
      access: AccessSection.parse({}),
      feeders: new Map([['board', { feeder }]]),
    });
    const cardRun = (card: string) =>
      seedRun(database, alpha, { ...failedRun, trigger_key: `board:${card}`, ticket: card });
    const runs = await Promise.all(['c-71', 'c-72', 'c-73', 'c-74'].map(cardRun));
    await database
      .insertInto('owed_writes')
      .values({
        extension: 'board',
        target: 'c-73',
        slot: 'status',
        desired: jsonb(
          JSON.stringify({
            state: 'Waiting',
            stage: 'waiting',
            assignee: 'person:ana@example.com',
          }),
        ),
        run_id: runs[2] ?? null,
      })
      .execute();
    const answers = await Promise.all(
      runs.map((run) =>
        reading(routes.runsRetry.input.parse({ runId: run, expectedVersion: 0 }), operator),
      ),
    );
    expect(answers.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'error_run_card_not_edgars',
      'ok',
      'ok',
      'error_tracker_unavailable',
    ]);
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

/**
 * The row of a feed of alpha.
 * @param extension The mount it reads.
 * @param name The feed's name.
 * @param settings The feed's settings.
 * @returns The row.
 */
function feedOf(extension: string, name: string, settings: JsonValue) {
  return { project_id: alpha, extension, name, settings: jsonb(settings), poll_seconds: 60 };
}

await database
  .insertInto('feeds')
  .values([
    feedOf('forge', 'pulls', { workflow: 'pr.review', tracker: 'none' }),
    feedOf('board', 'cards', { workflow: 'card.to-pr', tracker: 'board' }),
    feedOf('forge', 'alerts', { workflow: 'card.to-pr', tracker: 'none', trust: 'team' }),
  ])
  .execute();

describe('runsRetry trust', () => {
  const developer = { email: 'dev@example.com', role: 'operator', project: 'alpha' } as const;
  const linked = [{ ...developer, github_id: 583231 }];
  const pull = { trust: 'outside', item: { authorId: '583231', upstreamId: 'acme/app#7' } };
  const pulls = { mode: 'feeder_outside', feed: 'pulls', tracker: 'none' };
  const cards = { mode: 'feeder_team', feed: 'cards', tracker: 'board' };

  /**
   * Builds the retry handler under the grants as they stand at the retry.
   * @param grants The grants in `[access]`.
   * @returns The handler.
   */
  function retryUnder(grants: z.input<typeof AccessSection>['grants']) {
    const access = AccessSection.parse({ default_role: 'none', grants });
    return createRunsRetry({ ...dependencies, mounts, access, feeders: new Map() });
  }

  /**
   * Seeds a failed run of alpha with its settings and input.
   * @param settings The run's settings.
   * @param input The run's input.
   * @returns The run id.
   */
  async function failedWith(settings: JsonValue, input: JsonValue): Promise<string> {
    return seedRun(database, alpha, {
      ...failedRun,
      settings,
      input,
    });
  }

  /**
   * Retries a run and reads the settings and input of the run the retry started.
   * @param handler The retry handler.
   * @param run The run.
   * @returns The new run's mode and trust.
   */
  async function retried(handler: ReturnType<typeof createRunsRetry>, run: string) {
    const started = await handler(
      routes.runsRetry.input.parse({ runId: run, expectedVersion: 0 }),
      operator,
    );
    const row = await database
      .selectFrom('runs')
      .select(['settings', 'input'])
      .where('id', '=', started.ok ? started.value.runId : run)
      .executeTakeFirstOrThrow();
    const settings = z.object({ mode: z.string() }).parse(row.settings);
    const input = z.object({ trust: z.string().optional() }).parse(row.input);
    return { started: started.ok, mode: settings.mode, trust: input.trust };
  }

  test('starts a retry of a read-only pull request as a team run once the github_id of its author is in their grant', async () => {
    const kept = await failedWith({ ...pulls, intake: { author: { id: '583231' } } }, pull);
    const before = await failedWith(pulls, pull);
    const now = retryUnder(linked);
    const team = { started: true, mode: 'feeder_team', trust: 'team' };
    expect([await retried(now, kept), await retried(now, before)]).toEqual([team, team]);
  });

  test('starts a retry of a team card read-only once the grant of its author is removed', async () => {
    const author = { id: 'u-1', email: 'Dev@Example.com' };
    const card = { trust: 'team', item: { authorId: 'u-1' } };
    const kept = await failedWith({ ...cards, intake: { author } }, card);
    const before = await failedWith(cards, card);
    const removed = retryUnder([]);
    expect(await retried(removed, kept)).toEqual({
      started: true,
      mode: 'feeder_outside',
      trust: 'outside',
    });
    expect(await retried(removed, before)).toEqual({
      started: true,
      mode: 'feeder_team',
      trust: 'team',
    });
  });

  test('decides a card assigned to Edgar and an alert of a team feed as intake does', async () => {
    const assigned = await failedWith(
      { ...cards, intake: { author: { id: 'u-2' }, assigned: true } },
      { trust: 'team', item: { authorId: 'u-2' } },
    );
    const alert = await failedWith(
      { ...pulls, feed: 'alerts', intake: { author: { id: 'finding:dependabot:acme/app' } } },
      { trust: 'outside', item: { authorId: 'finding:dependabot:acme/app' } },
    );
    const team = { started: true, mode: 'feeder_team', trust: 'team' };
    const none = retryUnder([]);
    expect([await retried(none, assigned), await retried(none, alert)]).toEqual([team, team]);
  });

  test('retries a run with no item as it was, whatever the grants', async () => {
    const chat = await failedWith({ mode: 'feeder_team', thread: 't-1' }, { question: 'why' });
    const started = await retryUnder([])(
      routes.runsRetry.input.parse({ runId: chat, expectedVersion: 0 }),
      operator,
    );
    const row = await database
      .selectFrom('runs')
      .select(['settings', 'input'])
      .where('id', '=', started.ok ? started.value.runId : chat)
      .executeTakeFirstOrThrow();
    expect([started.ok, row.settings, row.input]).toEqual([
      true,
      { mode: 'feeder_team', thread: 't-1' },
      { question: 'why' },
    ]);
  });

  test('refuses a retry from a later stage once the trust changed, and starts one from the start', async () => {
    const run = await parkedRun();
    await database
      .updateTable('runs')
      .set({
        status: 'cancelled',
        park_reason: null,
        finished_at: new Date(),
        settings: jsonb({ ...pulls, intake: { author: { id: '583231' } } }),
        input: jsonb(pull),
      })
      .where('id', '=', run)
      .execute();
    const now = retryUnder(linked);
    const later = await now(
      routes.runsRetry.input.parse({ runId: run, expectedVersion: 0, fromStage: 2 }),
      operator,
    );
    expect(later.ok ? 'ok' : later.error.code).toBe('error_run_trust_changed');
    expect(await retried(now, run)).toEqual({ started: true, mode: 'feeder_team', trust: 'team' });
  });
});
