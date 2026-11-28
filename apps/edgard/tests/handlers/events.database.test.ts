import { routes } from '@edgar/contracts';
import { jsonb, type Database } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { decodeSequenced } from '../../src/handlers/cursor';
import { createEvents } from '../../src/handlers/events';
import { contextOf, seedProject, seedRun, seedStep } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const alpha = await seedProject(database, 'alpha');
const beta = await seedProject(database, 'beta');
const run = await seedRun(database, alpha, { status: 'running' });
const hidden = await seedRun(database, beta, { status: 'running' });
const viewer = await contextOf('viewer@example.com', {
  default_role: 'none',
  grants: [{ email: 'viewer@example.com', role: 'viewer', project: 'alpha' }],
});

/**
 * Appends a journal event to a run, a second in the past so it sits below the horizon.
 * @param target The test database.
 * @param runId The run.
 * @param n The event's number in the run.
 * @param at When it happened, or `transaction` for the start of its transaction, as the engine's writes do.
 * @returns Once it is written.
 */
async function journal(
  target: Database,
  runId: string,
  n: number,
  at: Date | 'transaction' = new Date(Date.now() - 1000),
): Promise<void> {
  await target
    .insertInto('step_events')
    .values({
      run_id: runId,
      n,
      epoch: 0,
      type: 'run_started',
      actor_kind: 'engine',
      actor_id: 'test',
      release: 'test-release',
      data: jsonb({}),
      ...(at === 'transaction' ? {} : { at }),
    })
    .execute();
}

/**
 * Builds a fake clock whose sleep advances it and runs a hook.
 * @param onSleep What to do on each sleep.
 * @returns The clock, and the sleeps it was asked for.
 */
function fakeClock(onSleep: () => Promise<void> = async () => undefined) {
  const slept: number[] = [];
  let time = 1_000_000;
  return {
    slept,
    now: () => time,
    sleep: async (milliseconds: number) => {
      slept.push(milliseconds);
      time += milliseconds;
      await onSleep();
    },
  };
}

let steps = 0;

/**
 * Opens a session of a run's step, or one already closed.
 * @param runId The run.
 * @param status Whether the session is still open.
 * @returns The session id.
 */
async function seedSession(runId: string, status: 'open' | 'closed'): Promise<string> {
  steps += 1;
  const step = await seedStep(database, runId, { name: `step-${steps}`, seq: steps, stage: 0 });
  const row = await database
    .insertInto('sessions')
    .values({
      run_id: runId,
      step_id: step,
      runtime: 'claude-code',
      model: 'test-model',
      prefix_sha256: Buffer.alloc(32),
      definition_sha256: Buffer.alloc(32),
      status,
      ...(status === 'closed' ? { outcome: 'completed', closed_at: new Date() } : {}),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Appends a transcript entry to a session at the start of its transaction, as the runtime's writes do, then waits until it sits below the horizon.
 * @param sessionId The session.
 * @param n The entry's number in the session.
 * @returns Once it is written.
 */
async function transcribe(sessionId: string, n: number): Promise<void> {
  await database
    .insertInto('session_events')
    .values({ session_id: sessionId, n, type: 'tool.requested', data: jsonb({ tool: 'bash' }) })
    .execute();
  await Bun.sleep(5);
}

/**
 * Reads the feed's head as the viewer.
 * @returns The cursor a feed with no cursor answers.
 */
async function headCursor(): Promise<string> {
  const latest = await createEvents({ database })(routes.events.input.parse({}), viewer);
  return latest.ok ? latest.value.cursor : '';
}

await journal(database, run, 1);
const head = await createEvents({ database })(routes.events.input.parse({}), viewer);
const start = head.ok ? head.value.cursor : '';

describe('events', () => {
  test('without a cursor, answers the head of the journal at once with no events', async () => {
    expect({
      events: head.ok ? head.value.events : 'failed',
      cursor: decodeSequenced(start).ok,
    }).toEqual({
      events: [],
      cursor: true,
    });
  });

  test('answers at once when a visible run changed after the cursor, and never a hidden run', async () => {
    await journal(database, hidden, 1);
    await journal(database, run, 2);
    const clock = fakeClock();
    const answer = await createEvents({ database, ...clock })(
      routes.events.input.parse({ after: start, wait: '25' }),
      viewer,
    );
    const version = await database
      .selectFrom('runs')
      .select('event_count')
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    expect({ events: answer.ok ? answer.value.events : 'failed', slept: clock.slept }).toEqual({
      events: [{ kind: 'run', runId: run, version: version.event_count }],
      slept: [],
    });
  });

  test('answers no events once the wait passed, sleeping a second at a time', async () => {
    const latest = await createEvents({ database })(routes.events.input.parse({}), viewer);
    const cursor = latest.ok ? latest.value.cursor : '';
    const clock = fakeClock();
    const answer = await createEvents({ database, ...clock })(
      routes.events.input.parse({ after: cursor, wait: '3' }),
      viewer,
    );
    expect({ answer, slept: clock.slept }).toEqual({
      answer: { ok: true, value: { cursor, events: [] } },
      slept: [1000, 1000, 1000],
    });
  });

  test('wakes on the poll after a change lands during the wait', async () => {
    const latest = await createEvents({ database })(routes.events.input.parse({}), viewer);
    const cursor = latest.ok ? latest.value.cursor : '';
    const clock = fakeClock(async () => {
      await journal(database, run, 3 + clock.slept.length, 'transaction');
      await Bun.sleep(5);
    });
    const answer = await createEvents({ database, ...clock })(
      routes.events.input.parse({ after: cursor, wait: '10' }),
      viewer,
    );
    expect({ runs: answer.ok ? answer.value.events.length : 0, slept: clock.slept }).toEqual({
      runs: 1,
      slept: [1000],
    });
  });

  test('clamps a wait above 25 seconds, and refuses a cursor no feed gave', async () => {
    const answer = await createEvents({ database })(
      routes.events.input.parse({ after: '123', wait: '0' }),
      viewer,
    );
    expect({
      wait: routes.events.input.parse({ wait: '600' }).wait,
      code: answer.ok ? 'ok' : answer.error.code,
    }).toEqual({ wait: 25, code: 'error_cursor_invalid' });
  });

  test("counts a run as changed while an open session of it writes its transcript, never a hidden run's, and starts the head after it", async () => {
    const open = await seedSession(run, 'open');
    const elsewhere = await seedSession(hidden, 'open');
    const cursor = await headCursor();
    await transcribe(elsewhere, 1);
    await transcribe(open, 1);
    const answer = await createEvents({ database })(
      routes.events.input.parse({ after: cursor, wait: '0' }),
      viewer,
    );
    const later = await createEvents({ database })(
      routes.events.input.parse({ after: await headCursor(), wait: '0' }),
      viewer,
    );
    expect({
      runs: answer.ok
        ? answer.value.events.map((event) => event.kind === 'run' && event.runId)
        : [],
      later: later.ok ? later.value.events : 'failed',
    }).toEqual({ runs: [run], later: [] });
  });

  test("reads no change from a closed session's transcript", async () => {
    const closed = await seedSession(run, 'closed');
    const cursor = await headCursor();
    await transcribe(closed, 1);
    const answer = await createEvents({ database })(
      routes.events.input.parse({ after: cursor, wait: '0' }),
      viewer,
    );
    expect(answer).toEqual({ ok: true, value: { cursor, events: [] } });
  });

  test('never passes over an event a transaction that started earlier has not committed yet', async () => {
    const feed = createEvents({ database });
    const latest = await feed(routes.events.input.parse({}), viewer);
    const cursor = latest.ok ? latest.value.cursor : '';
    const during = await database.transaction().execute(async (open) => {
      await journal(open, run, 100, 'transaction');
      await Bun.sleep(5);
      await journal(database, run, 101, 'transaction');
      return feed(routes.events.input.parse({ after: cursor }), viewer);
    });
    const after = await feed(routes.events.input.parse({ after: cursor }), viewer);
    expect({ during, events: after.ok ? after.value.events.length : 0 }).toEqual({
      during: { ok: true, value: { cursor, events: [] } },
      events: 1,
    });
  });
});
