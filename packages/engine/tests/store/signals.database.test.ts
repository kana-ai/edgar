import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, runId } from '@edgar/core';
import { transaction } from '@edgar/database';
import { race } from '@edgar/database/harness';
import { sql } from 'kysely';
import { memberId } from '@edgar/core';
import { cancelRun } from '../../src/store/cancel';
import { consumeSignal, sendSignal, type SignalInput } from '../../src/store/signals';
import {
  placeRun,
  release,
  runningRun,
  seedCardThread,
  seedProject,
  seedRun,
  seedStep,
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
 * A signal for a run.
 * @param run The run.
 * @param dedupeKey The dedupe key.
 * @returns The signal input.
 */
function answer(run: SignalInput['runId'], dedupeKey: string): SignalInput {
  return {
    runId: run,
    name: 'answer',
    dedupeKey,
    payload: { choice: 'yes' },
    sender: { kind: 'member', id: 'someone' },
    release,
  };
}

describe('sendSignal', () => {
  test('keeps an early signal until the wait step consumes it, once', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    const stepId = await seedStep(database(), { run_id: run, name: 'wait', kind: 'wait' });
    const sent = await transaction(database(), (open) => sendSignal(open, answer(run, 'first')));
    const consumed = await transaction(database(), async (open) =>
      ok([
        await consumeSignal(open, { runId: run, name: 'answer', stepId }),
        await consumeSignal(open, { runId: run, name: 'answer', stepId }),
      ]),
    );
    expect(sent).toMatchObject({ ok: true, value: { repeated: false } });
    expect(consumed.ok && consumed.value.map((signal) => signal?.payload)).toEqual([
      { choice: 'yes' },
      undefined,
    ]);
  });

  test('keeps two identical racing signals as one row with one receipt', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    const [first, second] = await race(
      database(),
      async (open, meet) => {
        await meet();
        return sendSignal(open, answer(run, 'same'));
      },
      async (open, meet) => {
        await meet();
        return sendSignal(open, answer(run, 'same'));
      },
    );
    const rows = await database()
      .selectFrom('signals')
      .select('id')
      .where('run_id', '=', run)
      .execute();
    const receipts = [first, second].map((result) =>
      result.ok ? result.value.signalId : 'failed',
    );
    expect(rows).toHaveLength(1);
    expect(new Set(receipts)).toEqual(new Set(rows.map((row) => row.id)));
  });

  test('wakes a run that waits on a signal of the same name, and no other', async () => {
    const fence = await runningRun(database());
    await database()
      .updateTable('runs')
      .set({
        status: 'waiting',
        waiting_on: 'signal',
        wait_signal: 'answer',
        wake_at: sql<Date>`now() + interval '1 hour'`,
      })
      .where('id', '=', fence.runId)
      .execute();
    await transaction(database(), (open) =>
      sendSignal(open, { ...answer(fence.runId, 'other'), name: 'unrelated' }),
    );
    const unwoken = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    await transaction(database(), (open) => sendSignal(open, answer(fence.runId, 'wake')));
    const run = await database()
      .selectFrom('runs')
      .select(['status', 'waiting_on'])
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    const types = await database()
      .selectFrom('step_events')
      .select('type')
      .where('run_id', '=', fence.runId)
      .orderBy('n')
      .execute();
    expect(unwoken.status).toBe('waiting');
    expect(run).toEqual({ status: 'pending', waiting_on: null });
    expect(types.map((row) => row.type).slice(-2)).toEqual(['signal_kept', 'run_woken']);
  });

  test('leaves the deadline alone when a cancel wins the run before a person answers', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    await placeRun(database(), run, 'running');
    await database()
      .updateTable('runs')
      .set({ status: 'waiting', waiting_on: 'person', wait_signal: 'answer' })
      .where('id', '=', run)
      .execute();
    const before = await database()
      .selectFrom('runs')
      .select('deadline_at')
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    const [cancelled, answered] = await race(
      database(),
      async (open, meet) => {
        const done = await cancelRun(
          open,
          run,
          { kind: 'member', id: memberId.parse(crypto.randomUUID()) },
          release,
        );
        await meet();
        return done;
      },
      async (open, meet) => {
        await meet();
        return sendSignal(open, answer(run, 'late'));
      },
    );
    const after = await database()
      .selectFrom('runs')
      .select(['status', 'deadline_at', 'deadline_seconds'])
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    expect([cancelled.ok, answered.ok]).toEqual([true, true]);
    expect(after).toEqual({
      status: 'cancelled',
      deadline_at: before.deadline_at,
      deadline_seconds: null,
    });
  });

  test("tells the question's thread once which member answered, and names nobody else", async () => {
    const answered = await seedRun(database(), await seedProject(database()));
    const stranger = await seedRun(database(), await seedProject(database()));
    for (const run of [answered, stranger]) {
      await seedCardThread(database(), run);
      await placeRun(database(), run, 'running');
      await database()
        .updateTable('runs')
        .set({ status: 'waiting', waiting_on: 'person', wait_signal: 'answer' })
        .where('id', '=', run)
        .execute();
    }
    const email = `${crypto.randomUUID()}@example.com`;
    await database()
      .insertInto('members')
      .values({ identity: `test:${email}`, email, display_name: 'Jane Doe' })
      .execute();
    const words = `  Option   A,\n\n because ${'it fits '.repeat(60)}`;
    const signal = { ...answer(answered, 'question:1'), answeredBy: email, answer: words };
    await transaction(database(), (open) => sendSignal(open, signal));
    await transaction(database(), (open) => sendSignal(open, signal));
    await transaction(database(), (open) =>
      sendSignal(open, { ...answer(stranger, 'question:1'), answeredBy: 'nobody@example.com' }),
    );
    const updates = await database()
      .selectFrom('outbox')
      .select(['run_id', 'dedupe_key', 'payload'])
      .where('run_id', 'in', [answered, stranger])
      .where('dedupe_key', 'like', '%:answered:%')
      .execute();
    const quote = `Option A, because ${'it fits '.repeat(35).trim()}…`;
    expect(quote.length).toBeLessThanOrEqual(301);
    expect(updates).toEqual([
      {
        run_id: answered,
        dedupe_key: `${answered}:answered:question:1`,
        payload: {
          kind: 'question_update',
          question: `${answered}:question`,
          update: { kind: 'answered', by: { name: 'Jane Doe', email }, answer: quote },
        },
      },
    ]);
  });

  test('refuses a signal for a missing run with error_run_not_found', async () => {
    const result = await transaction(database(), (open) =>
      sendSignal(open, answer(runId.parse(crypto.randomUUID()), 'x')),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'error_run_not_found' } });
  });
});
