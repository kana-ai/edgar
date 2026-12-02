import { freshDatabase } from '@edgar/database/harness';
import type { RunStatus } from '@edgar/engine';
import { afterAll, describe, expect, test } from 'bun:test';
import { liveQuestions } from '../../src/handlers/questions';
import { seedProject, seedRun, seedStep, unreachableDatabase } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(async () => {
  await fresh.drop();
});

const live = liveQuestions(database);
const project = await seedProject(database, 'live');

/**
 * Seeds a run with one wait step that asked.
 * @param status The run's status.
 * @param step The status of the step that asked.
 * @param waitingOn What the run waits on.
 * @returns The run and the step.
 */
async function asked(
  status: RunStatus,
  step: 'waiting' | 'running' | 'succeeded' | 'failed' | 'cancelled',
  waitingOn: 'person' | 'signal' | null = status === 'waiting' ? 'person' : null,
) {
  const over = ['succeeded', 'failed', 'cancelled'];
  const now = new Date();
  const run = await seedRun(database, project, {
    status,
    started_at: now,
    waiting_on: waitingOn,
    ...(waitingOn === 'signal' ? { wake_at: now } : {}),
    ...(status === 'parked' ? { park_reason: 'outcome_unknown' } : {}),
    ...(status === 'failed' ? { failure: { code: 'error_wait_timed_out' } } : {}),
    ...(over.includes(status) ? { finished_at: now } : {}),
  });
  const question = await seedStep(database, run, {
    name: 'ask',
    seq: 0,
    stage: 0,
    kind: 'wait',
    status: step,
    started_at: now,
    ...(over.includes(step) ? { finished_at: now } : {}),
  });
  return { run, question };
}

/**
 * Reads what the live questions say of some ids.
 * @param ids The ids.
 * @returns The map's entries.
 */
async function read(...ids: readonly string[]) {
  const found = await live(ids);
  return found.ok ? Object.fromEntries(found.value) : found.error.code;
}

describe('liveQuestions', () => {
  test('says a question a run waits on is current and waits', async () => {
    const { question } = await asked('waiting', 'waiting');
    expect(await read(question)).toEqual({ [question]: { current: question, waits: true } });
  });

  test.each(['pending', 'claimed', 'running', 'parked'] as const)(
    'keeps the question of a %s run whose step still waits, since the wait may refuse the words that woke it',
    async (status) => {
      const { question } = await asked(status, 'waiting');
      expect(await read(question)).toEqual({ [question]: { current: question, waits: false } });
    },
  );

  test('says a run that waits on a signal does not wait on a person', async () => {
    const { question } = await asked('waiting', 'waiting', 'signal');
    expect(await read(question)).toEqual({ [question]: { current: question, waits: false } });
  });

  test.each(['succeeded', 'failed', 'cancelled'] as const)(
    'leaves out the question of a %s run, even one whose step was left waiting',
    async (status) => {
      const { question } = await asked(status, 'waiting');
      expect(await read(question)).toEqual({});
    },
  );

  test.each(['succeeded', 'failed', 'cancelled'] as const)(
    'leaves out a question whose step %s while its run goes on',
    async (step) => {
      const { question } = await asked('waiting', step);
      expect(await read(question)).toEqual({});
    },
  );

  test('names the newest question of the same wait for an earlier one, and leaves out one of another wait', async () => {
    const { run, question } = await asked('waiting', 'succeeded');
    const other = await seedStep(database, run, {
      name: 'plan',
      seq: 1,
      stage: 0,
      kind: 'wait',
      status: 'succeeded',
      started_at: new Date(),
      finished_at: new Date(),
    });
    const newest = await seedStep(database, run, {
      name: 'ask',
      seq: 2,
      stage: 0,
      kind: 'wait',
      status: 'waiting',
      iteration: 2,
    });
    const current = { current: newest, waits: true };
    expect(await read(question, other, newest)).toEqual({ [question]: current, [newest]: current });
  });

  test('names the newest of two open questions of one wait', async () => {
    const { run, question } = await asked('waiting', 'waiting');
    const newest = await seedStep(database, run, {
      name: 'ask',
      seq: 1,
      stage: 0,
      kind: 'wait',
      status: 'waiting',
      started_at: new Date(),
      iteration: 1,
    });
    expect(await read(question)).toEqual({ [question]: { current: newest, waits: true } });
  });

  test('leaves out an unknown id and one that is no id, and asks nothing of an empty list', async () => {
    const { question } = await asked('waiting', 'waiting');
    expect(await read(crypto.randomUUID(), 'q-1', '')).toEqual({});
    expect(await read('q-1', question)).toEqual({ [question]: { current: question, waits: true } });
    const down = liveQuestions(unreachableDatabase());
    const none = await down(['q-1']);
    expect(none.ok && none.value.size).toBe(0);
  });

  test('returns the failure of a database it cannot reach', async () => {
    const down = unreachableDatabase();
    const found = await liveQuestions(down)([crypto.randomUUID()]);
    expect(found.ok).toBe(false);
    await down.destroy();
  });
});
