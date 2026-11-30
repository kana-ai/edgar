import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { err, ok, type Forge, type ProviderError, type Releases, type RunId } from '@edgar/core';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { deploySignal, watchDeploys } from '../../src/feeds/deploys';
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
  message: 'nothing answered',
  fix: 'try again',
  retry: 'temporary',
  progress: 'sent_without_answer',
  provider: 'test',
  operation: 'releases.running',
  vendorCode: undefined,
  target: undefined,
  cause: undefined,
};

const live = 'aa218f56b14c9653891f9e74264a383fa43fefbd';

const never = async () => err(unavailable);

const forge: Forge = {
  head: never,
  branch: never,
  commit: never,
  pull: never,
  findPull: never,
  openDraft: never,
  checks: never,
  rerun: never,
  ready: never,
  contains: async (_repository, ancestor) => ok(ancestor === '1'.repeat(40)),
};

const releases: Releases = {
  running: async () =>
    ok({
      kind: 'placed',
      fleets: [{ fleet: 'east', commit: live, deployedAt: '2026-11-30T10:00:00Z' }],
    }),
};

/**
 * Seeds a run waiting on `deploy.live` with its waiting step.
 * @param commit The merged commit it watches.
 * @param deadline When its wait is overdue.
 * @returns The run id.
 */
async function waitingOn(commit: string, deadline: string): Promise<RunId> {
  const fence = await runningRun(database());
  await database()
    .updateTable('runs')
    .set({
      status: 'waiting',
      waiting_on: 'signal',
      wait_signal: deploySignal,
      wake_at: sql<Date>`now() + interval '30 days'`,
    })
    .where('id', '=', fence.runId)
    .execute();
  const input = {
    releases: 'ledger',
    service: 'api',
    environment: 'production',
    forge: 'github',
    repository: 'octo/example',
    commit,
    deadline,
  };
  await seedStep(database(), {
    run_id: fence.runId,
    name: 'deploy',
    kind: 'wait',
    status: 'waiting',
    input: JSON.stringify(input),
  });
  return fence.runId;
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

describe('watchDeploys', () => {
  test('tells a run once that its fix is live, another that its wait is overdue, and leaves a third waiting', async () => {
    const held = await waitingOn('1'.repeat(40), '2026-12-10T00:00:00.000Z');
    const late = await waitingOn('2'.repeat(40), '2026-11-30T00:00:00.000Z');
    const waiting = await waitingOn('3'.repeat(40), '2026-12-10T00:00:00.000Z');
    const options = {
      releases: new Map([['ledger', releases]]),
      forges: new Map([['github', forge]]),
      release,
      signal: new AbortController().signal,
      limit: 50,
      now: () => new Date('2026-12-01T00:00:00Z'),
      held: new Map<string, boolean>(),
    };
    const first = await watchDeploys(database(), options);
    const second = await watchDeploys(database(), options);
    expect(first).toEqual(ok({ checked: 3, live: 1, overdue: 1, failed: 0, failures: [] }));
    expect(second).toEqual(ok({ checked: 1, live: 0, overdue: 0, failed: 0, failures: [] }));
    expect(await stateOf(held)).toEqual({
      status: 'pending',
      payloads: [
        {
          outcome: 'live',
          environment: 'production',
          fleets: [{ fleet: 'east', commit: live, deployedAt: '2026-11-30T10:00:00Z' }],
        },
      ],
    });
    expect(await stateOf(late)).toEqual({
      status: 'pending',
      payloads: [{ outcome: 'overdue', environment: 'production' }],
    });
    expect(await stateOf(waiting)).toEqual({ status: 'waiting', payloads: [] });
  });
});
