import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { err, ok, type Forge, type ProviderError, type PullRequest, type RunId } from '@edgar/core';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { pullSignal, watchPulls } from '../../src/feeds/pulls';
import { release, runningRun, seedStep } from '../seed';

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

const unavailable: ProviderError = {
  code: 'error_test_unavailable',
  kind: 'unavailable',
  message: 'the forge did not answer',
  fix: 'try again',
  retry: 'temporary',
  progress: 'sent_without_answer',
  provider: 'test',
  operation: 'pulls.get',
  vendorCode: undefined,
  target: undefined,
  cause: undefined,
};

/** What the fake forge says of a pull request: its state, or an open one that conflicts or whose mergeable state is still unknown. */
type Said = PullRequest['state'] | 'conflicting' | 'computing';

/**
 * A forge whose only working read is `pull`, answering each pull number with a state, or failing for numbers it does not know.
 * @param states What the forge says of each pull request by number.
 * @returns The forge.
 */
function forgeOf(states: ReadonlyMap<number, Said>): Forge {
  const never = async () => err(unavailable);
  return {
    head: never,
    branch: never,
    commit: never,
    findPull: never,
    openDraft: never,
    checks: never,
    rerun: never,
    ready: never,
    pull: async (_repository, number) => {
      const said = states.get(number);
      if (said === undefined) return err(unavailable);
      const open = said === 'conflicting' || said === 'computing';
      return ok({
        number,
        url: `https://github.com/octo/example/pull/${number}`,
        head: `edgar/${number}`,
        headSha: 'a'.repeat(40),
        draft: false,
        state: open ? 'open' : said,
        ...(open ? { mergeable: said === 'conflicting' ? 'conflicting' : 'unknown' } : {}),
      });
    },
  };
}

/**
 * Seeds a run waiting on `pull.closed` with its waiting step.
 * @param input The waiting step's input.
 * @returns The run id.
 */
async function waitingOn(input: unknown): Promise<RunId> {
  const fence = await runningRun(database());
  await database()
    .updateTable('runs')
    .set({
      status: 'waiting',
      waiting_on: 'signal',
      wait_signal: pullSignal,
      wake_at: sql<Date>`now() + interval '14 days'`,
    })
    .where('id', '=', fence.runId)
    .execute();
  await seedStep(database(), {
    run_id: fence.runId,
    name: 'merge',
    kind: 'wait',
    status: 'waiting',
    input: JSON.stringify(input),
  });
  return fence.runId;
}

/**
 * Moves every run left waiting on a pull request by an earlier test to a time wait, so each test sees only its own runs whatever the order.
 * @returns Once moved.
 */
async function forgetPullWaits(): Promise<void> {
  await database()
    .updateTable('runs')
    .set({ wait_signal: null, waiting_on: 'time' })
    .where('wait_signal', '=', pullSignal)
    .execute();
}

/**
 * Reads a run's status and the payloads of its kept signals.
 * @param run The run.
 * @returns Its status and signal payloads.
 */
async function stateOf(run: RunId) {
  const row = await database()
    .selectFrom('runs')
    .select('status')
    .where('id', '=', run)
    .executeTakeFirstOrThrow();
  const signals = await database()
    .selectFrom('signals')
    .select('payload')
    .where('run_id', '=', run)
    .execute();
  return { status: row.status, payloads: signals.map((signal) => signal.payload) };
}

describe('watchPulls', () => {
  test('signals the run whose pull request was merged or closed, once, and leaves an open one waiting', async () => {
    await forgetPullWaits();
    const merged = await waitingOn({ mount: 'github', repository: 'octo/example', number: 1 });
    const closed = await waitingOn({ mount: 'github', repository: 'octo/example', number: 2 });
    const open = await waitingOn({ mount: 'github', repository: 'octo/example', number: 3 });
    const forges = new Map([
      [
        'github',
        forgeOf(
          new Map([
            [1, 'merged'],
            [2, 'closed'],
            [3, 'open'],
          ]),
        ),
      ],
    ]);
    const options = { forges, release, signal: new AbortController().signal, limit: 50 };
    const first = await watchPulls(database(), options);
    const second = await watchPulls(database(), options);
    expect(first).toEqual(ok({ checked: 3, closed: 2, failed: 0 }));
    expect(second).toEqual(ok({ checked: 1, closed: 0, failed: 0 }));
    expect(await stateOf(merged)).toMatchObject({
      status: 'pending',
      payloads: [{ number: 1, state: 'merged' }],
    });
    expect(await stateOf(closed)).toMatchObject({
      status: 'pending',
      payloads: [{ number: 2, state: 'closed' }],
    });
    expect(await stateOf(open)).toEqual({ status: 'waiting', payloads: [] });
  });

  test('wakes the run whose open pull request conflicts, once per head, and leaves one whose mergeable state is unknown waiting', async () => {
    await forgetPullWaits();
    const conflicting = await waitingOn({ mount: 'github', repository: 'octo/example', number: 4 });
    const computing = await waitingOn({ mount: 'github', repository: 'octo/example', number: 5 });
    const said = new Map<number, Said>([
      [4, 'conflicting'],
      [5, 'computing'],
    ]);
    const forges = new Map([['github', forgeOf(said)]]);
    const options = { forges, release, signal: new AbortController().signal, limit: 50 };
    expect(await watchPulls(database(), options)).toEqual(ok({ checked: 2, closed: 1, failed: 0 }));
    expect(await stateOf(conflicting)).toMatchObject({
      status: 'pending',
      payloads: [{ number: 4, state: 'conflicting', head: 'a'.repeat(40) }],
    });
    expect(await stateOf(computing)).toEqual({ status: 'waiting', payloads: [] });
  });

  test('counts a failed read, an unknown mount and a malformed input as failed and signals nothing', async () => {
    await forgetPullWaits();
    const unread = await waitingOn({ mount: 'github', repository: 'octo/example', number: 9 });
    const unmounted = await waitingOn({ mount: 'gitlab', repository: 'octo/example', number: 1 });
    const malformed = await waitingOn({ mount: 'github', repository: '../escape', number: 1 });
    const dotted = await waitingOn({ mount: 'github', repository: 'octo/..', number: 1 });
    const forges = new Map([['github', forgeOf(new Map([[1, 'merged']]))]]);
    const tally = await watchPulls(database(), {
      forges,
      release,
      signal: new AbortController().signal,
      limit: 50,
    });
    expect(tally).toEqual(ok({ checked: 4, closed: 0, failed: 4 }));
    for (const run of [unread, unmounted, malformed, dotted])
      expect(await stateOf(run)).toEqual({ status: 'waiting', payloads: [] });
  });
});
