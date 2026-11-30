import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { epoch, ok, runId, stepId, type RunId, type StepId } from '@edgar/core';
import { race, freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { jsonb, transaction } from '@edgar/database';
import { runMoves, runStatuses, type RunStatus } from '../../src/machine/run';
import type { StepStatus } from '../../src/machine/step';
import { cancelRun } from '../../src/store/cancel';
import { append, commit, type Actor, type Intent, type RunPatch } from '../../src/store/guard';
import { newLeaseToken, type Fence } from '../../src/store/leases';
import { claimRun, placeRun, release, seedProject, seedRun, seedStep } from '../seed';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function database(): FreshDatabase['database'] {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current.database;
}

/**
 * Seeds a run and claims it.
 * @returns The holder's fence.
 */
async function claimedRun(): Promise<Fence> {
  return claimRun(database(), await seedRun(database(), await seedProject(database())));
}

/**
 * The intent that starts a claimed run.
 * @param actor Who starts it.
 * @param run The run.
 * @returns The claimed to running intent.
 */
function start(actor: Actor, run: RunId): Intent<'claimed'> {
  return {
    runId: run,
    actor,
    release,
    run: { from: 'claimed', to: 'running' },
    event: { type: 'run_started', data: {} },
  };
}

/**
 * Brands a step id read back from an insert.
 * @param value The uuid.
 * @returns The step id.
 */
function stepIdOf(value: string): StepId {
  return stepId.parse(value);
}

const moves: Readonly<Record<RunStatus, readonly RunStatus[]>> = runMoves;

const illegal = runStatuses.flatMap((from) =>
  runStatuses
    .filter((to) => to !== from && !moves[from].includes(to))
    .map((to): readonly [RunStatus, RunStatus] => [from, to]),
);

const everyMove = runStatuses.flatMap((from) => moves[from].map((to) => `${from}>${to}`));

/** What a run row shows of a move: its state, epoch, journal length, and whether it finished. */
interface Shown {
  readonly status: RunStatus;
  readonly epoch: number;
  readonly events: number;
  readonly lines: number;
  readonly finished: boolean;
}

/**
 * Reads what a run row and its journal show.
 * @param run The run.
 * @returns The run's state, epoch, event count, journal lines and whether finished_at is set.
 */
async function shown(run: RunId): Promise<Shown> {
  const row = await database()
    .selectFrom('runs')
    .select((builder) => [
      'status',
      'epoch',
      'event_count',
      'finished_at',
      builder
        .selectFrom('step_events')
        .select((count) => count.fn.countAll<string>().as('n'))
        .whereRef('step_events.run_id', '=', 'runs.id')
        .as('lines'),
    ])
    .where('id', '=', run)
    .executeTakeFirstOrThrow();
  return {
    status: row.status,
    epoch: row.epoch,
    events: row.event_count,
    lines: Number(row.lines),
    finished: row.finished_at !== null,
  };
}

/**
 * The run columns a move to a state sets, so the row passes the run checks.
 * @param to The state.
 * @returns The columns.
 */
function shapeOf(to: RunStatus): RunPatch {
  return {
    waiting_on: to === 'waiting' ? 'person' : null,
    park_reason: to === 'parked' ? 'crash_budget' : null,
    ...(to === 'failed' ? { failure: jsonb({ code: 'error_test_failed', kind: 'internal' }) } : {}),
  };
}

/**
 * Commits a run move as the engine at the run's current epoch; an ending from running also ends a step, a local one that succeeds or a running one that fails.
 * @param run The run.
 * @param from The state the run is in.
 * @param to The state to move to.
 * @returns The commit's result.
 */
async function engineMove(run: RunId, from: RunStatus, to: RunStatus) {
  const at = await shown(run);
  const ending = from === 'running' && (to === 'succeeded' || to === 'failed') ? to : undefined;
  const stepFrom: StepStatus = ending === 'succeeded' ? 'pending' : 'running';
  const step =
    ending === undefined
      ? undefined
      : {
          id: await seedStep(database(), {
            run_id: run,
            name: crypto.randomUUID(),
            kind: 'local',
            status: stepFrom,
          }),
          from: stepFrom,
          to: ending,
        };
  return transaction(database(), (open) =>
    commit(open, {
      runId: run,
      actor: { kind: 'engine', id: 'test', epoch: epoch.parse(at.epoch) },
      release,
      run: { from, to, set: shapeOf(to) },
      ...(step === undefined ? {} : { step }),
      event: { type: 'run_started', data: {} },
    }),
  );
}

/**
 * The next number of a seeded generator, so a failing sequence repeats.
 * @param state The generator state, advanced in place.
 * @returns A number from 0 to 1.
 */
function next(state: { value: number }): number {
  state.value = (state.value + 0x6d2b79f5) | 0;
  let mixed = Math.imul(state.value ^ (state.value >>> 15), 1 | state.value);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
}

beforeAll(async () => {
  fresh.current = await freshDatabase();
});

afterAll(async () => {
  await fresh.current?.drop();
});

describe('commit', () => {
  test('lets one of two holders at the same epoch win and refuses the other with error_run_moved', async () => {
    const fence = await claimedRun();
    const [first, second] = await race(
      database(),
      async (open, meet) => {
        await meet();
        return commit(open, start({ kind: 'holder', fence }, fence.runId));
      },
      async (open, meet) => {
        await meet();
        return commit(open, start({ kind: 'holder', fence }, fence.runId));
      },
    );
    const codes = [first, second]
      .map((result) => (result.ok ? 'ok' : result.error.code))
      .toSorted();
    expect(codes).toEqual(['error_run_moved', 'ok']);
  });

  test('refuses a wrong token at the right epoch with error_run_moved', async () => {
    const fence = await claimedRun();
    const forged = { ...fence, token: newLeaseToken() };
    const result = await transaction(database(), (open) =>
      commit(open, start({ kind: 'holder', fence: forged }, fence.runId)),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'error_run_moved' } });
  });

  test('refuses a missing run with error_run_not_found', async () => {
    const fence = await claimedRun();
    const missing = runId.parse(crypto.randomUUID());
    const result = await transaction(database(), (open) =>
      commit(open, start({ kind: 'holder', fence }, missing)),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'error_run_not_found' } });
  });

  test('writes the event at n equal to the run event count in the same transaction', async () => {
    const fence = await claimedRun();
    const result = await transaction(database(), (open) =>
      commit(open, start({ kind: 'holder', fence }, fence.runId)),
    );
    const run = await database()
      .selectFrom('runs')
      .select(['status', 'event_count'])
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    const events = await database()
      .selectFrom('step_events')
      .select(['n', 'type'])
      .where('run_id', '=', fence.runId)
      .orderBy('n')
      .execute();
    expect(result).toEqual({ ok: true, value: { epoch: fence.epoch, n: 3 } });
    expect(run).toEqual({ status: 'running', event_count: 3 });
    expect(events).toEqual([
      { n: 1, type: 'run_created' },
      { n: 2, type: 'run_claimed' },
      { n: 3, type: 'run_started' },
    ]);
  });

  test('bumps the epoch for an engine actor, which fences the old holder out', async () => {
    const fence = await claimedRun();
    const engine: Actor = { kind: 'engine', id: 'reaper', epoch: fence.epoch };
    const requeued = await transaction(database(), (open) =>
      commit(open, {
        runId: fence.runId,
        actor: engine,
        release,
        run: { from: 'claimed', to: 'pending' },
        event: { type: 'run_requeued', data: {} },
      }),
    );
    const late = await transaction(database(), (open) =>
      commit(open, start({ kind: 'holder', fence }, fence.runId)),
    );
    expect(requeued).toMatchObject({ ok: true, value: { epoch: epoch.parse(fence.epoch + 1) } });
    expect(late).toMatchObject({ ok: false, error: { code: 'error_run_moved' } });
  });

  test('rolls back the run move when the step is not in the expected state', async () => {
    const fence = await claimedRun();
    const step = await database()
      .insertInto('steps')
      .values({
        run_id: fence.runId,
        name: 'prepare',
        seq: 0,
        stage: 0,
        kind: 'local',
        display: 'hidden',
        max_attempts: 1,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const result = await transaction(database(), (open) =>
      commit(open, {
        ...start({ kind: 'holder', fence }, fence.runId),
        step: { id: stepIdOf(step.id), from: 'running', to: 'succeeded' },
      }),
    );
    const run = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(result).toMatchObject({ ok: false, error: { code: 'error_run_moved' } });
    expect(run.status).toBe('claimed');
  });
});

describe('append', () => {
  test('adds a journal line without changing the state or the epoch', async () => {
    const fence = await claimedRun();
    const result = await transaction(database(), (open) =>
      append(open, {
        runId: fence.runId,
        actor: { kind: 'member', id: 'someone' },
        release,
        event: { type: 'run_cancel_requested', data: {} },
      }),
    );
    expect(result).toEqual({ ok: true, value: { epoch: fence.epoch, n: 3 } });
  });
});

describe('commit against the run move table', () => {
  test.each(illegal)(
    'refuses the move from %s to %s with error_engine_move_refused and writes nothing',
    async (from, to) => {
      const run = await seedRun(database(), await seedProject(database()));
      await placeRun(database(), run, from);
      const before = await shown(run);
      const result = await engineMove(run, from, to);
      expect(result).toMatchObject({ ok: false, error: { code: 'error_engine_move_refused' } });
      expect(await shown(run)).toEqual(before);
    },
  );

  test('keeps the run row and its journal in step through a seeded sequence of claims, starts, step endings, waits, parks, requeues, cancels, retries and refused moves', async () => {
    const generator = { value: 20261130 };
    const seen: string[] = [];
    let run = await seedRun(database(), await seedProject(database()));
    for (let move = 0; move < 1200; move += 1) {
      const before = await shown(run);
      if (before.finished && next(generator) < 0.5) {
        run = await seedRun(database(), await seedProject(database()));
        seen.push('retry');
        continue;
      }
      const choices = next(generator) < 0.7 ? moves[before.status] : runStatuses;
      const to = choices[Math.floor(next(generator) * choices.length)] ?? 'pending';
      if (to === before.status) continue;
      const legal = moves[before.status].includes(to);
      const result =
        to === 'claimed' && before.status === 'pending'
          ? ok(await claimRun(database(), run))
          : to === 'cancelled' && before.status !== 'running' && legal
            ? await transaction(database(), (open) =>
                cancelRun(open, run, { kind: 'member', id: 'someone' }, release),
              )
            : await engineMove(run, before.status, to);
      const after = await shown(run);
      seen.push(legal ? `${before.status}>${to}` : 'refused');
      expect({
        result: result.ok ? 'ok' : result.error.code,
        status: after.status,
        epoch: after.epoch - before.epoch,
        events: after.events - before.events,
        lines: after.lines,
        finished: after.finished,
      }).toEqual({
        result: legal ? 'ok' : 'error_engine_move_refused',
        status: legal ? to : before.status,
        epoch: legal ? 1 : 0,
        events: legal ? 1 : 0,
        lines: after.events,
        finished: legal
          ? to === 'succeeded' || to === 'failed' || to === 'cancelled'
          : before.finished,
      });
    }
    expect([...new Set(seen)].toSorted()).toEqual([...everyMove, 'refused', 'retry'].toSorted());
  });
});
