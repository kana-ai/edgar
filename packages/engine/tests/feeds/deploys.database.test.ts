import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { err, ok, type Forge, type ProviderError, type Releases, type RunId } from '@edgar/core';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { deploySignal, watchDeploys } from '../../src/feeds/deploys';
import { troubleBound, watchTroubleSignal } from '../../src/feeds/faults';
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
 * Takes earlier tests' runs off the deploy wait, so a pass reads only this test's runs.
 * @returns Once they are off it.
 */
async function forgetDeployWaits(): Promise<void> {
  await database()
    .updateTable('runs')
    .set({ wait_signal: null, waiting_on: 'time' })
    .where('wait_signal', '=', deploySignal)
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

describe('watchDeploys', () => {
  test('tells a run once that its fix is live, another that its wait is overdue, and leaves a third waiting', async () => {
    await forgetDeployWaits();
    const held = await waitingOn('1'.repeat(40), '2026-12-10T00:00:00.000Z');
    const late = await waitingOn('2'.repeat(40), '2026-11-30T00:00:00.000Z');
    const waiting = await waitingOn('3'.repeat(40), '2026-12-10T00:00:00.000Z');
    const options = {
      releases: new Map([['ledger', releases]]),
      forges: new Map([['github', forge]]),
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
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

  test("judges a waiting run against its project's current releases target, not the one stored at the merge", async () => {
    await forgetDeployWaits();
    const run = await waitingOn('1'.repeat(40), '2026-12-10T00:00:00.000Z');
    const project = await database()
      .selectFrom('runs')
      .innerJoin('projects', 'projects.id', 'runs.project_id')
      .select('projects.slug')
      .where('runs.id', '=', run)
      .executeTakeFirstOrThrow();
    const stale: Releases = {
      running: async () =>
        ok({
          kind: 'placed',
          fleets: [{ fleet: 'east', commit: '9'.repeat(40), deployedAt: '2026-11-19T10:00:00Z' }],
        }),
    };
    const builds: Forge = {
      ...forge,
      contains: async (_repository, ancestor, build) =>
        ok(ancestor === '1'.repeat(40) && build === live),
    };
    const options = {
      releases: new Map([
        ['ledger', stale],
        ['stage-ledger', releases],
      ]),
      forges: new Map([['github', builds]]),
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
      now: () => new Date('2026-12-01T00:00:00Z'),
      held: new Map<string, boolean>(),
      targets: new Map([
        [project.slug, { releases: 'stage-ledger', service: 'api', environment: 'staging' }],
      ]),
    };
    const pass = await watchDeploys(database(), options);
    expect(pass).toEqual(ok({ checked: 1, live: 1, overdue: 0, failed: 0, failures: [] }));
    expect(await stateOf(run)).toEqual({
      status: 'pending',
      payloads: [
        {
          outcome: 'live',
          environment: 'staging',
          fleets: [{ fleet: 'east', commit: live, deployedAt: '2026-11-30T10:00:00Z' }],
        },
      ],
    });
  });

  test('keeps why a run cannot be checked once its watch failed the bound of passes in a row, once per reason, and keeps it waiting', async () => {
    await forgetDeployWaits();
    const stuck = await waitingOn('4'.repeat(40), '2026-12-10T00:00:00.000Z');
    const options = {
      releases: new Map([['ledger', { running: never }]]),
      forges: new Map([['github', forge]]),
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
      now: () => new Date('2026-12-01T00:00:00Z'),
      held: new Map<string, boolean>(),
    };
    const kept = [];
    for (let pass = 1; pass <= troubleBound + 2; pass += 1) {
      await watchDeploys(database(), options);
      kept.push((await stateOf(stuck)).payloads.length);
    }
    expect(kept).toEqual([...Array.from({ length: troubleBound - 1 }, () => 0), 1, 1, 1]);
    const signals = await database()
      .selectFrom('signals')
      .select(['name', 'payload', 'status'])
      .where('run_id', '=', stuck)
      .execute();
    expect(signals).toEqual([
      {
        name: watchTroubleSignal,
        payload: { watch: 'deploy', stage: 'placement', code: 'error_test_unavailable' },
        status: 'kept',
      },
    ]);
    expect((await stateOf(stuck)).status).toBe('waiting');
  });

  test('clears the kept reason on the first pass that checks the run, and keeps a new one when the watch fails again', async () => {
    await forgetDeployWaits();
    const stuck = await waitingOn('5'.repeat(40), '2026-12-10T00:00:00.000Z');
    const failing = new Map([['ledger', { running: never }]]);
    const options = {
      releases: failing,
      forges: new Map([['github', forge]]),
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
      now: () => new Date('2026-12-01T00:00:00Z'),
      held: new Map<string, boolean>(),
    };
    const passes = async (count: number, working: boolean) => {
      for (let pass = 1; pass <= count; pass += 1)
        await watchDeploys(database(), {
          ...options,
          releases: working ? new Map([['ledger', releases]]) : failing,
        });
    };
    const kept = async () =>
      database()
        .selectFrom('signals')
        .select(['payload'])
        .where('run_id', '=', stuck)
        .where('name', '=', watchTroubleSignal)
        .orderBy('created_at')
        .execute();
    await passes(troubleBound, false);
    await passes(1, true);
    const reason = { watch: 'deploy', stage: 'placement', code: 'error_test_unavailable' };
    expect(await kept()).toEqual([{ payload: { ...reason, cleared: true } }]);
    await passes(troubleBound, false);
    expect(await kept()).toEqual([{ payload: { ...reason, cleared: true } }, { payload: reason }]);
    expect((await stateOf(stuck)).status).toBe('waiting');
  });
});
