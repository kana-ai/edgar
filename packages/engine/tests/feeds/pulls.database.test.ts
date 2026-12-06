import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  err,
  isBackground,
  microUsd,
  projectId,
  ok,
  untrusted,
  upstreamId,
  type FeedComment,
  type Forge,
  type ProviderError,
  type PullRequest,
  type RunId,
} from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { troubleBound, watchTroubleSignal, type WatchFailure } from '../../src/feeds/faults';
import { watchPulls } from '../../src/feeds/pulls';
import { claimWriter, releaseWriter } from '../../src/feeds/revisions';
import {
  cardClosedSignal,
  partEndedSignal,
  pullSignal,
  sendSignal,
  writerSignal,
} from '../../src/store/signals';
import { syncFeeds } from '../../src/feeds/sync';
import {
  placeRun,
  release,
  runningRun,
  seedProject,
  seedRun,
  seedStep,
  testWorkflow,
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
 * Seeds a run waiting on `pull.closed` with its waiting step, whose watch says its pull request was announced unless the input says otherwise.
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
    input: JSON.stringify(
      typeof input === 'object' && input !== null ? { announce: false, ...input } : input,
    ),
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
 * Reads a run's status and the payloads of its kept signals, a review's claim on its branch aside.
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
    .where('name', '<>', writerSignal)
    .execute();
  return { status: row.status, payloads: signals.map((signal) => signal.payload) };
}

/**
 * Keeps the signal that a run's card closed upstream, as a poll does.
 * @param run The run.
 * @returns Once kept.
 */
async function cardClosed(run: RunId): Promise<void> {
  const kept = await transaction(database(), (open) =>
    sendSignal(open, {
      runId: run,
      name: cardClosedSignal,
      dedupeKey: '2099-01-02T00:00:00.000Z',
      payload: {},
      sender: { kind: 'feeder', id: 'cards' },
      release,
    }),
  );
  expect(kept.ok).toBe(true);
}

/**
 * Keeps the ending one part of a change across repositories told a run, as the part's last step does.
 * @param run The run that planned the change, or the first attempt it retries.
 * @param part The part's run, by which the ending is kept once.
 * @returns Once kept.
 */
async function partEnded(run: RunId, part: string): Promise<void> {
  const kept = await transaction(database(), (open) =>
    sendSignal(open, {
      runId: run,
      name: partEndedSignal,
      dedupeKey: part,
      payload: { project: 'api', ending: 'declined', reason: 'The fault is already fixed.' },
      sender: { kind: 'engine', id: 'parts' },
      release,
    }),
  );
  expect(kept.ok).toBe(true);
}

/**
 * Reads the comments owed on pull requests that say their card closed upstream.
 * @returns Each comment's mount, target, slot and status.
 */
async function closedComments() {
  return database()
    .selectFrom('owed_writes')
    .select(['extension', 'target', 'slot', 'status'])
    .where('slot', 'like', 'comment:card_closed:%')
    .orderBy('target')
    .execute();
}

/**
 * Waits a while, so another transaction can get as far as it will.
 * @param milliseconds How long.
 * @returns Once the time passed.
 */
async function pause(milliseconds: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

describe('watchPulls', () => {
  test('tells an open pull request once that its card closed upstream, and says nothing on one that merged', async () => {
    await forgetPullWaits();
    const open = await waitingOn({ mount: 'github', repository: 'octo/example', number: 6 });
    const merged = await waitingOn({ mount: 'github', repository: 'octo/example', number: 7 });
    const quiet = await waitingOn({ mount: 'github', repository: 'octo/example', number: 8 });
    await cardClosed(open);
    await cardClosed(merged);
    const said = new Map<number, Said>([
      [6, 'open'],
      [7, 'merged'],
      [8, 'open'],
    ]);
    const forges = new Map([['github', forgeOf(said)]]);
    const options = {
      forges,
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
    };
    await watchPulls(database(), options);
    await database().updateTable('owed_writes').set({ status: 'settled' }).execute();
    expect(await watchPulls(database(), options)).toEqual(
      ok({ checked: 2, closed: 0, failed: 0, failures: [] }),
    );
    expect(await closedComments()).toEqual([
      {
        extension: 'github',
        target: 'octo/example#6',
        slot: `comment:card_closed:${open}`,
        status: 'settled',
      },
    ]);
    expect((await stateOf(quiet)).status).toBe('waiting');
  });

  test('wakes the run resting on an open pull request once for each ending a part of its change kept on it, or on the first attempt it retries, and leaves waiting one whose endings were heard and one whose watch names no parts', async () => {
    await forgetPullWaits();
    const watch = { mount: 'github', repository: 'octo/example', parts: true };
    const told = await waitingOn({ ...watch, number: 10 });
    const retried = await waitingOn({ ...watch, number: 11 });
    const heard = await waitingOn({ ...watch, number: 12 });
    const alone = await waitingOn({ mount: 'github', repository: 'octo/example', number: 13 });
    const first = await seedRun(database(), await seedProject(database()));
    await database()
      .updateTable('runs')
      .set({ retry_of: first, retry_from_stage: 0 })
      .where('id', '=', retried)
      .execute();
    await partEnded(told, 'part-1');
    await partEnded(first, 'part-2');
    await partEnded(heard, 'part-3');
    await partEnded(alone, 'part-4');
    await database()
      .updateTable('signals')
      .set({ status: 'taken' })
      .where('run_id', '=', heard)
      .execute();
    const said = new Map<number, Said>([
      [10, 'open'],
      [11, 'open'],
      [12, 'open'],
      [13, 'open'],
    ]);
    const options = {
      forges: new Map([['github', forgeOf(said)]]),
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
    };
    expect(await watchPulls(database(), options)).toEqual(
      ok({ checked: 4, closed: 2, failed: 0, failures: [] }),
    );
    const word = { state: 'part_ended', head: 'a'.repeat(40), draft: false };
    const woken = await stateOf(told);
    expect(woken.status).toBe('pending');
    expect(woken.payloads).toContainEqual({
      number: 10,
      url: 'https://github.com/octo/example/pull/10',
      ...word,
    });
    expect(await stateOf(retried)).toMatchObject({
      status: 'pending',
      payloads: [{ number: 11, ...word }],
    });
    expect((await stateOf(heard)).status).toBe('waiting');
    expect((await stateOf(alone)).status).toBe('waiting');
  });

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
    const options = {
      forges,
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
    };
    const first = await watchPulls(database(), options);
    const second = await watchPulls(database(), options);
    expect(first).toEqual(ok({ checked: 3, closed: 2, failed: 0, failures: [] }));
    expect(second).toEqual(ok({ checked: 1, closed: 0, failed: 0, failures: [] }));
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
    const options = {
      forges,
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
    };
    expect(await watchPulls(database(), options)).toEqual(
      ok({ checked: 2, closed: 1, failed: 0, failures: [] }),
    );
    expect(await stateOf(conflicting)).toMatchObject({
      status: 'pending',
      payloads: [{ number: 4, state: 'conflicting', head: 'a'.repeat(40) }],
    });
    expect(await stateOf(computing)).toEqual({ status: 'waiting', payloads: [] });
  });

  test('leaves a run waiting on a conflict while a revision of it is under way, and wakes it once the revision ended', async () => {
    await forgetPullWaits();
    const parent = await waitingOn({ mount: 'github', repository: 'octo/example', number: 4 });
    const { project_id: project } = await database()
      .selectFrom('runs')
      .select('project_id')
      .where('id', '=', parent)
      .executeTakeFirstOrThrow();
    const revision = await seedRun(database(), projectId.parse(project), 'revise:c9');
    await database()
      .updateTable('runs')
      .set({ input: jsonb({ runId: parent }) })
      .where('id', '=', revision)
      .execute();
    const forges = new Map([['github', forgeOf(new Map<number, Said>([[4, 'conflicting']]))]]);
    const options = {
      forges,
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
    };
    await watchPulls(database(), options);
    expect(await stateOf(parent)).toEqual({ status: 'waiting', payloads: [] });
    await placeRun(database(), revision, 'running');
    await database()
      .updateTable('runs')
      .set({ status: 'succeeded', finished_at: new Date() })
      .where('id', '=', revision)
      .execute();
    await watchPulls(database(), options);
    expect(await stateOf(parent)).toMatchObject({
      status: 'pending',
      payloads: [{ number: 4, state: 'conflicting' }],
    });
  });

  test("leaves a run waiting on a conflict while a review holds its branch's claim, and wakes it once the review handed its push over", async () => {
    await forgetPullWaits();
    const parent = await waitingOn({ mount: 'github', repository: 'octo/example', number: 6 });
    const { project_id: project } = await database()
      .selectFrom('runs')
      .select('project_id')
      .where('id', '=', parent)
      .executeTakeFirstOrThrow();
    const review = await seedRun(database(), projectId.parse(project), 'pull:6');
    await transaction(database(), async (open) =>
      ok(await claimWriter(open, parent, review, release)),
    );
    const forges = new Map([['github', forgeOf(new Map<number, Said>([[6, 'conflicting']]))]]);
    const options = {
      forges,
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
    };
    await watchPulls(database(), options);
    expect(await stateOf(parent)).toEqual({ status: 'waiting', payloads: [] });
    await transaction(database(), async (open) => ok(await releaseWriter(open, review)));
    await watchPulls(database(), options);
    expect(await stateOf(parent)).toMatchObject({
      status: 'pending',
      payloads: [{ number: 6, state: 'conflicting' }],
    });
  });

  test('skips a run another transaction holds while it starts a revision of it, and the next pass then leaves the run waiting', async () => {
    await forgetPullWaits();
    const parent = await waitingOn({ mount: 'github', repository: 'octo/example', number: 5 });
    const { project_id: project } = await database()
      .selectFrom('runs')
      .select('project_id')
      .where('id', '=', parent)
      .executeTakeFirstOrThrow();
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let locked = false;
    const revision = await seedRun(database(), projectId.parse(project), 'revise:c10');
    const starting = transaction(database(), async (locking) => {
      await locking.selectFrom('runs').select('id').where('id', '=', parent).forUpdate().execute();
      await locking
        .updateTable('runs')
        .set({ input: jsonb({ runId: parent }) })
        .where('id', '=', revision)
        .execute();
      locked = true;
      await gate;
      return ok(undefined);
    });
    while (!locked) await pause(10);
    const forges = new Map([['github', forgeOf(new Map<number, Said>([[5, 'conflicting']]))]]);
    const options = { forges, release, signal: new AbortController().signal, limit: 50 };
    const skipped = await watchPulls(database(), options);
    open();
    await starting;
    const checked = await watchPulls(database(), options);
    expect([skipped, checked]).toEqual([
      ok({ checked: 0, closed: 0, failed: 0, failures: [] }),
      ok({ checked: 1, closed: 0, failed: 0, failures: [] }),
    ]);
    expect(await stateOf(parent)).toEqual({ status: 'waiting', payloads: [] });
  });

  test('counts a failed read, an unknown mount and a malformed input as failed, with the run, the stage and the code, and signals nothing', async () => {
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
      checkSeconds: 0,
    });
    const expected: WatchFailure[] = [
      {
        kind: 'failed',
        stage: 'pull',
        code: 'error_test_unavailable',
        retry: 'temporary',
        operation: 'pulls.get',
        runId: unread,
      },
      { kind: 'failed', stage: 'forge_unmounted', runId: unmounted },
      { kind: 'failed', stage: 'input', runId: malformed },
      { kind: 'failed', stage: 'input', runId: dotted },
    ];
    const byRun = (left: WatchFailure, right: WatchFailure) =>
      left.runId.localeCompare(right.runId);
    expect(tally.ok && [...tally.value.failures].sort(byRun)).toEqual(expected.sort(byRun));
    expect(tally.ok && tally.value.failed).toBe(4);
    for (const run of [unread, unmounted, malformed, dotted])
      expect(await stateOf(run)).toEqual({ status: 'waiting', payloads: [] });
  });
});

describe('watchPulls across workers', () => {
  /**
   * Makes every claimed check of the given runs due now, as once the interval passed.
   * @param runs The runs.
   * @returns Once due.
   */
  async function dueNow(runs: readonly RunId[]): Promise<void> {
    await database()
      .updateTable('watch_checks')
      .set({ due_at: sql<Date>`now() - interval '1 second'` })
      .where('run_id', 'in', runs)
      .execute();
  }

  /**
   * Reads when a run's watch next checks it.
   * @param run The run.
   * @returns The due time.
   */
  async function dueOf(run: RunId): Promise<Date> {
    const row = await database()
      .selectFrom('watch_checks')
      .select('due_at')
      .where('run_id', '=', run)
      .executeTakeFirstOrThrow();
    return row.due_at;
  }

  /**
   * A forge whose pull requests stay open and whose every read takes a while.
   * @param milliseconds How long each read takes.
   * @returns The forge.
   */
  function slowForge(milliseconds: number): Forge {
    const open = forgeOf(
      new Map<number, Said>([
        [3, 'open'],
        [4, 'open'],
      ]),
    );
    return {
      ...open,
      pull: async (repository, number, signal) => {
        await pause(milliseconds);
        return open.pull(repository, number, signal);
      },
    };
  }

  /**
   * Reads which runs are due now and the failed checks counted for each.
   * @param runs The runs.
   * @returns Each run's due state and count, in the order given.
   */
  async function checksOf(runs: readonly RunId[]) {
    const rows = await sql<{
      readonly run_id: string;
      readonly due: boolean;
      readonly failures: number | null;
    }>`
      SELECT run_id, due_at <= now() AS due, failures FROM watch_checks WHERE run_id = ANY(${runs}::uuid[])`.execute(
      database(),
    );
    return runs.map((run) => rows.rows.find((row) => row.run_id === run));
  }

  test('makes the claimed runs it did not check due at once when a shutdown stops the pass', async () => {
    await forgetPullWaits();
    const runs = [
      await waitingOn({ mount: 'github', repository: 'acme/app', number: 3 }),
      await waitingOn({ mount: 'github', repository: 'acme/app', number: 3 }),
      await waitingOn({ mount: 'github', repository: 'acme/app', number: 3 }),
    ];
    const stop = new AbortController();
    const open = forgeOf(new Map<number, Said>([[3, 'open']]));
    const forge: Forge = {
      ...open,
      pull: async (repository, number, signal) => {
        const read = await open.pull(repository, number, signal);
        stop.abort();
        return read;
      },
    };
    const pass = await watchPulls(database(), {
      forges: new Map([['github', forge]]),
      release,
      signal: stop.signal,
      limit: 50,
    });
    const due = (await checksOf(runs)).filter((check) => check?.due === true);
    expect([pass.ok && pass.value.checked, due.length]).toEqual([1, 2]);
  });

  test('counts a check a shutdown cut off as no failure, and makes its run due at once', async () => {
    await forgetPullWaits();
    const run = await waitingOn({ mount: 'github', repository: 'acme/app', number: 9 });
    const stop = new AbortController();
    const forge: Forge = {
      ...forgeOf(new Map<number, Said>()),
      pull: async () => {
        stop.abort();
        return err(unavailable);
      },
    };
    const pass = await watchPulls(database(), {
      forges: new Map([['github', forge]]),
      release,
      signal: stop.signal,
      limit: 50,
    });
    expect(pass).toEqual(ok({ checked: 0, closed: 0, failed: 0, failures: [] }));
    expect(await checksOf([run])).toEqual([{ run_id: run, due: true, failures: null }]);
  });

  test('makes a run due one interval after its check ends, not after the claim', async () => {
    await forgetPullWaits();
    const run = await waitingOn({ mount: 'github', repository: 'acme/app', number: 3 });
    const options = {
      forges: new Map([['github', slowForge(1500)]]),
      release,
      signal: new AbortController().signal,
      limit: 50,
    };
    await watchPulls(database(), options);
    const left = await sql<{ readonly seconds: number }>`
      SELECT extract(epoch FROM due_at - now())::float8 AS seconds FROM watch_checks WHERE run_id = ${run}`.execute(
      database(),
    );
    expect(left.rows[0]?.seconds).toBeGreaterThan(59);
    expect(left.rows[0]?.seconds).toBeLessThanOrEqual(60);
  });

  test('stops starting checks once the budget of its batch is spent, so a check never outlives the lease', async () => {
    await forgetPullWaits();
    await waitingOn({ mount: 'github', repository: 'acme/app', number: 3 });
    await waitingOn({ mount: 'github', repository: 'acme/app', number: 4 });
    const pass = await watchPulls(database(), {
      forges: new Map([['github', slowForge(100)]]),
      release,
      signal: new AbortController().signal,
      limit: 2,
      checkSeconds: 0,
      checkBudgetSeconds: 0.02,
    });
    expect(pass.ok && pass.value.checked).toBe(1);
  });

  test('checks each waiting run once per interval however many workers watch, as background work, and a run whose check failed comes back after the interval', async () => {
    await forgetPullWaits();
    const open = await waitingOn({ mount: 'github', repository: 'acme/app', number: 3 });
    const failing = await waitingOn({ mount: 'github', repository: 'acme/app', number: 9 });
    const reads: number[] = [];
    const background: boolean[] = [];
    const counted = forgeOf(new Map<number, Said>([[3, 'open']]));
    const forge: Forge = {
      ...counted,
      pull: async (repository, number, signal) => {
        reads.push(number);
        background.push(isBackground(signal));
        return counted.pull(repository, number, signal);
      },
    };
    const worker = () => ({
      forges: new Map([['github', forge]]),
      release,
      signal: new AbortController().signal,
      limit: 50,
    });
    const first = await watchPulls(database(), worker());
    const second = await watchPulls(database(), worker());
    await dueNow([open, failing]);
    const third = await watchPulls(database(), worker());
    expect([first, second, third].map((pass) => pass.ok && pass.value.checked)).toEqual([2, 0, 2]);
    expect(reads.sort((left, right) => left - right)).toEqual([3, 3, 9, 9]);
    expect(background).toEqual([true, true, true, true]);
  });

  test('counts failed checks in a row across workers, so the reason is kept once the bound is reached whichever worker checks', async () => {
    await forgetPullWaits();
    const stuck = await waitingOn({ mount: 'github', repository: 'acme/app', number: 9 });
    const worker = () => ({
      forges: new Map([['github', forgeOf(new Map<number, Said>())]]),
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
    });
    const workers = [worker(), worker()];
    for (let pass = 0; pass < troubleBound; pass += 1)
      await watchPulls(database(), workers[pass % 2] ?? worker());
    const kept = await database()
      .selectFrom('signals')
      .select('payload')
      .where('run_id', '=', stuck)
      .where('name', '=', watchTroubleSignal)
      .execute();
    expect(kept).toEqual([
      { payload: { watch: 'pull', stage: 'pull', code: 'error_test_unavailable' } },
    ]);
  });

  test('counts a check a rate limit refused toward no kept reason, marks its failure limited, and puts the run off until the reset', async () => {
    await forgetPullWaits();
    const limited = await waitingOn({ mount: 'github', repository: 'acme/app', number: 2 });
    const reset = new Date(Date.now() + 600_000);
    const refused: ProviderError = {
      ...unavailable,
      code: 'error_test_rate_limited',
      kind: 'rate_limited',
      progress: 'refused',
      retryAt: reset,
    };
    const forge: Forge = { ...forgeOf(new Map<number, Said>()), pull: async () => err(refused) };
    const options = {
      forges: new Map([['github', forge]]),
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
    };
    const passes = [];
    for (let pass = 0; pass <= troubleBound; pass += 1) {
      passes.push(await watchPulls(database(), options));
      if (pass === 0) expect(await dueOf(limited)).toEqual(reset);
      await dueNow([limited]);
    }
    const kept = await database()
      .selectFrom('signals')
      .select('payload')
      .where('run_id', '=', limited)
      .where('name', '=', watchTroubleSignal)
      .execute();
    expect(kept).toEqual([]);
    expect(passes[0]).toEqual(
      ok({
        checked: 1,
        closed: 0,
        failed: 1,
        failures: [
          {
            kind: 'failed',
            stage: 'pull',
            code: 'error_test_rate_limited',
            retry: 'temporary',
            operation: 'pulls.get',
            limited: true,
            retryAt: reset,
            runId: limited,
          },
        ],
      }),
    );
  });
});

describe('watchPulls reading comments', () => {
  const pullUrl = 'https://github.com/acme/app/pull/7';

  /**
   * A change-request review on the watched pull request, written after the wait began.
   * @param id The comment id.
   * @param author The author's numeric GitHub id.
   * @returns The comment.
   */
  function review(id: string, author: string): FeedComment {
    return {
      commentId: id,
      on: upstreamId.parse('acme/app#7'),
      onUrl: pullUrl,
      author: { id: author, email: undefined },
      body: untrusted('Please document the new parameter in the README.'),
      url: `${pullUrl}#${id}`,
      createdAt: new Date(Date.now() + 60_000).toISOString(),
      source: 'pull',
    };
  }

  /**
   * Seeds a project fed from a card tracker, not the forge, and its card run waiting for its pull request to merge.
   * @returns The project id.
   */
  async function cardRunWaiting() {
    await forgetPullWaits();
    const project = await seedProject(database());
    const feeders = [
      { mount: 'cards', name: 'cards', poll_seconds: 60, workflow: 'test.flow', tracker: 'none' },
    ];
    await transaction(database(), async (open) =>
      ok(await syncFeeds(open, [{ projectId: project, feeders }])),
    );
    const run = await seedRun(database(), project, 'cards:CARD-1');
    const done = { status: 'succeeded', started_at: new Date(), finished_at: new Date() } as const;
    await database()
      .insertInto('steps')
      .values({
        run_id: run,
        seq: 1,
        stage: 0,
        display: 'tool',
        max_attempts: 3,
        name: 'draft',
        kind: 'local',
        ...done,
        output: JSON.stringify({ pull: { number: 7, url: pullUrl } }),
      })
      .execute();
    await seedStep(database(), {
      run_id: run,
      name: 'merge',
      kind: 'wait',
      status: 'waiting',
      input: JSON.stringify({
        mount: 'github',
        repository: 'acme/app',
        number: 7,
        announce: false,
      }),
    });
    await placeRun(database(), run, 'running');
    await database()
      .updateTable('runs')
      .set({
        status: 'waiting',
        ticket: 'CARD-1',
        waiting_on: 'signal',
        wait_signal: pullSignal,
        wake_at: sql<Date>`now() + interval '14 days'`,
        settings: JSON.stringify({ feed: 'cards', tracker: 'none', mode: 'feeder_team' }),
      })
      .where('id', '=', run)
      .execute();
    return project;
  }

  /**
   * The watch options with a forge whose pull request stays open and whose comments are given, read by the comment intake with one team member's GitHub id.
   * @param comments The comments the forge lists.
   * @returns The options.
   */
  function reading(comments: readonly FeedComment[]) {
    const forge: Forge = {
      ...forgeOf(new Map([[7, 'computing']])),
      comments: async () => ok(comments),
    };
    return {
      forges: new Map([['github', forge]]),
      release,
      signal: new AbortController().signal,
      limit: 10,
      checkSeconds: 0,
      intake: {
        kinds: new Map([['github', 'github']]),
        comments: {
          workflows: [
            testWorkflow(),
            { ...testWorkflow(), name: 'card.revise', triggers: ['revise' as const] },
          ],
          access: {
            grants: [{ email: 'team@example.com', role: 'operator' as const, github_id: 4242 }],
            bots: [],
          },
          release,
          budget: microUsd.parse(1_000_000),
          deadlineSeconds: 3600,
          kinds: new Map(),
        },
      },
    };
  }

  /**
   * Reads the revise runs a project's comments started.
   * @param project The project.
   * @returns Their trigger keys.
   */
  async function revisions(project: string) {
    const rows = await database()
      .selectFrom('runs')
      .select('trigger_key')
      .where('project_id', '=', project)
      .where('workflow', '=', 'card.revise')
      .execute();
    return rows.map((row) => row.trigger_key);
  }

  test('reads the comments written since the run first waited for the merge, so one written while it decided afresh after a push is read', async () => {
    const project = await cardRunWaiting();
    const run = await database()
      .selectFrom('runs')
      .select('id')
      .where('project_id', '=', project)
      .executeTakeFirstOrThrow();
    const first = new Date(Date.now() - 3_600_000);
    await database()
      .updateTable('steps')
      .set({ iteration: 1 })
      .where('run_id', '=', run.id)
      .where('name', '=', 'merge')
      .execute();
    await seedStep(database(), {
      run_id: run.id,
      seq: 5,
      name: 'merge',
      kind: 'wait',
      status: 'succeeded',
      created_at: first,
      started_at: first,
      finished_at: first,
      input: JSON.stringify({
        mount: 'github',
        repository: 'acme/app',
        number: 7,
        announce: false,
      }),
    });
    const asked: Date[] = [];
    const forge: Forge = {
      ...forgeOf(new Map([[7, 'computing']])),
      comments: async (_repository, _number, since) => {
        asked.push(since);
        return ok([]);
      },
    };
    await watchPulls(database(), { ...reading([]), forges: new Map([['github', forge]]) });
    expect(asked.map((since) => since.getTime())).toEqual([first.getTime()]);
  });

  test("starts one revise run for a team member's review on the pull request of a run whose card came from another tracker", async () => {
    const project = await cardRunWaiting();
    const options = reading([review('review:1', '4242')]);
    await watchPulls(database(), options);
    await watchPulls(database(), options);
    expect(await revisions(project)).toEqual(['revise:review:1']);
  });

  test('starts the revise run of a run moved to a project that reads no feed of its mount, in that project', async () => {
    const project = await cardRunWaiting();
    const away = await seedProject(database());
    await database()
      .updateTable('runs')
      .set((row) => ({
        project_id: away,
        settings: sql`${row.ref('settings')} || ${jsonb({ feed_project: project })}`,
      }))
      .where('project_id', '=', project)
      .execute();
    await watchPulls(database(), reading([review('review:mv', '4242')]));
    expect(await revisions(away)).toEqual(['revise:review:mv']);
    const revise = await database()
      .selectFrom('runs')
      .select('settings')
      .where('project_id', '=', away)
      .where('workflow', '=', 'card.revise')
      .executeTakeFirstOrThrow();
    expect(revise.settings).toMatchObject({ feed: 'cards', feed_project: project });
  });

  test('replies to a review where it was written: the revise run answers on the forge that holds the pull request, not on the card tracker', async () => {
    const project = await cardRunWaiting();
    await watchPulls(database(), reading([review('review:3', '4242')]));
    const run = await database()
      .selectFrom('runs')
      .select(sql<string>`input->'item'->>'mount'`.as('mount'))
      .where('project_id', '=', project)
      .where('workflow', '=', 'card.revise')
      .executeTakeFirstOrThrow();
    expect(run.mount).toBe('github');
  });

  test('starts nothing for a review by someone with no grant', async () => {
    const project = await cardRunWaiting();
    await watchPulls(database(), reading([review('review:2', '999')]));
    expect(await revisions(project)).toEqual([]);
  });
});

describe('watchPulls on runs that ended with a draft nobody was told of', () => {
  /**
   * Seeds a run that ended, its watch kept at its end still asking to hear its pull request marked ready.
   * @param number Its pull request's number.
   * @param minutesAgo How long ago it ended.
   * @param status How it ended.
   * @returns The run id.
   */
  async function endedOn(
    number: number,
    minutesAgo: number,
    status: 'failed' | 'cancelled' = 'failed',
  ): Promise<RunId> {
    const fence = await runningRun(database());
    await database()
      .updateTable('runs')
      .set({
        status,
        finished_at: new Date(Date.now() - minutesAgo * 60_000),
        failure: jsonb({ code: 'error_ci_stopped' }),
      })
      .where('id', '=', fence.runId)
      .execute();
    const watch = { mount: 'github', repository: 'octo/example', number, announce: true };
    await seedStep(database(), {
      run_id: fence.runId,
      name: 'ended',
      kind: 'local',
      input: JSON.stringify({ halt: { code: 'error_ci_stopped' }, watch }),
    });
    return fence.runId;
  }

  test('reads each at most once per interval, least recently checked first, stops for good on a merged, closed or unreadable one, and announces each ready one once', async () => {
    const reads = new Map<number, number>();
    const said = (number: number): PullRequest['state'] | 'gone' | 'ready' => {
      if (number <= 107) return 'merged';
      if (number <= 114) return 'closed';
      return number <= 120 ? 'gone' : 'ready';
    };
    const never = async () => err(unavailable);
    const forge: Forge = {
      head: never,
      branch: never,
      commit: never,
      findPull: never,
      openDraft: never,
      checks: never,
      rerun: never,
      ready: never,
      pull: async (_repository, number) => {
        reads.set(number, (reads.get(number) ?? 0) + 1);
        const state = said(number);
        if (state === 'gone') return err({ ...unavailable, kind: 'not_found', retry: 'permanent' });
        const url = `https://github.com/octo/example/pull/${number}`;
        const open = state === 'ready';
        return ok({
          number,
          url,
          head: 'h',
          headSha: 'a'.repeat(40),
          draft: false,
          state: open ? 'open' : state,
        });
      },
    };
    const numbers = Array.from({ length: 25 }, (_, index) => 101 + index);
    const runs = new Map<string, number>();
    for (const number of numbers) runs.set(await endedOn(number, 200 - number), number);
    const announced: number[] = [];
    const options = {
      forges: new Map([['github', forge]]),
      release,
      signal: new AbortController().signal,
      limit: 5,
      checkSeconds: 3600,
      late: async (_open: unknown, run: RunId) => {
        const number = runs.get(run);
        if (number !== undefined) announced.push(number);
      },
    };
    for (const _pass of [1, 2, 3, 4, 5, 6]) await watchPulls(database(), options);
    expect(announced.toSorted((a, b) => a - b)).toEqual([121, 122, 123, 124, 125]);
    expect(numbers.map((number) => reads.get(number) ?? 0)).toEqual(numbers.map(() => 1));
  });

  /**
   * A forge whose only working read is `pull`, saying each pull request is as the map has it now.
   * @param states What each pull request is, by number.
   * @returns The forge.
   */
  function forgeSaying(states: Map<number, 'ready' | 'merged'>): Forge {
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
        const said = states.get(number) ?? 'ready';
        const url = `https://github.com/octo/example/pull/${number}`;
        const state = said === 'ready' ? 'open' : 'merged';
        return ok({ number, url, head: 'h', headSha: 'a'.repeat(40), draft: false, state });
      },
    };
  }

  test('never announces a run a person cancelled, whatever its pull request becomes', async () => {
    const cancelled = await endedOn(301, 1, 'cancelled');
    const announced: string[] = [];
    await watchPulls(database(), {
      forges: new Map([['github', forgeSaying(new Map())]]),
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
      late: async (_open: unknown, run: RunId) => {
        announced.push(run);
      },
    });
    expect(announced).not.toContain(cancelled);
  });

  test("the end of an ended run's watch leaves the merge watch's own check alone, so a run back at its merge wait hears its merge", async () => {
    await forgetPullWaits();
    const states = new Map<number, 'ready' | 'merged'>([[302, 'ready']]);
    const run = await endedOn(302, 1);
    await database()
      .insertInto('watch_checks')
      .values({ run_id: run, due_at: sql<Date>`now() - interval '1 minute'` })
      .execute();
    const announced: string[] = [];
    const options = {
      forges: new Map([['github', forgeSaying(states)]]),
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
      late: async (_open: unknown, late: RunId) => {
        announced.push(late);
      },
    };
    await watchPulls(database(), options);
    expect(announced).toEqual([run]);
    const back = await transaction(database(), async (open) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(open);
      await open
        .updateTable('runs')
        .set({
          status: 'waiting',
          waiting_on: 'signal',
          wait_signal: pullSignal,
          wake_at: sql<Date>`now() + interval '14 days'`,
          finished_at: null,
          failure: null,
        })
        .where('id', '=', run)
        .execute();
      return ok(undefined);
    });
    expect(back.ok).toBe(true);
    await seedStep(database(), {
      run_id: run,
      name: 'merge',
      kind: 'wait',
      status: 'waiting',
      seq: 1,
      iteration: 1,
      input: JSON.stringify({
        mount: 'github',
        repository: 'octo/example',
        number: 302,
        announce: false,
      }),
    });
    states.set(302, 'merged');
    await watchPulls(database(), options);
    expect(await stateOf(run)).toMatchObject({ payloads: [{ number: 302, state: 'merged' }] });
  });

  test("drops an ended run's check once the run left the 14 days or is gone, and keeps a stopped one inside them", async () => {
    const old = await endedOn(303, 15 * 24 * 60);
    const stopped = await endedOn(304, 1);
    const gone = crypto.randomUUID();
    await database()
      .insertInto('watch_sweeps')
      .values(
        [old, stopped, gone].map((run) => ({
          name: `end:${run}`,
          due_at: sql<Date>`'infinity'::timestamptz`,
        })),
      )
      .execute();
    await watchPulls(database(), {
      forges: new Map([['github', forgeSaying(new Map())]]),
      release,
      signal: new AbortController().signal,
      limit: 50,
      checkSeconds: 0,
      late: async () => {},
    });
    const left = await database()
      .selectFrom('watch_sweeps')
      .select('name')
      .where('name', 'in', [`end:${old}`, `end:${stopped}`, `end:${gone}`])
      .execute();
    expect(left.map((row) => row.name)).toEqual([`end:${stopped}`]);
  });
});
