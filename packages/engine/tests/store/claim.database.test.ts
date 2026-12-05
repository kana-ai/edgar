import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  err,
  memberId,
  microUsd,
  ok,
  projectId,
  runId,
  workerId,
  type ProjectId,
  type RunId,
} from '@edgar/core';
import { transaction } from '@edgar/database';
import { race } from '@edgar/database/harness';
import { sql } from 'kysely';
import { spendState } from '../../src/budget/caps';
import { claimRuns, claimStatement, type ClaimRequest } from '../../src/store/claim';
import { holdClaims, releaseClaims } from '../../src/store/hold';
import { allowCard, disallowCard, pauseWork, resumeWork } from '../../src/store/pause';
import {
  release,
  runningRun,
  seedProject,
  seedRun,
  seedSpend,
  seedStep,
  seedWorker,
  testWorkflow,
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
 * A claim pass of the test workflow.
 * @param workerId The claiming worker.
 * @param free The free slots.
 * @returns The claim request.
 */
function request(workerId: ClaimRequest['workerId'], free: number): ClaimRequest {
  return { workerId, free, after: null, workflows: [testWorkflow()], release };
}

/**
 * Sets the stored priority of a run.
 * @param run The run.
 * @param priority The rank, 0 urgent to 3 low.
 * @returns Once stored.
 */
async function prioritize(run: RunId, priority: number): Promise<void> {
  await database().updateTable('runs').set({ priority }).where('id', '=', run).execute();
}

/**
 * Counts the held runs of the test workflow that no step took to stage 1, which a cap below stage 1 counts.
 * @returns The count.
 */
async function heldEarly(): Promise<number> {
  const held = await database()
    .selectFrom('runs')
    .select((row) => row.fn.countAll<number>().as('n'))
    .where('status', 'in', ['claimed', 'running'])
    .where('workflow', '=', 'test.flow')
    .where((row) =>
      row.not(
        row.exists(
          row
            .selectFrom('steps')
            .select('steps.id')
            .whereRef('steps.run_id', '=', 'runs.id')
            .where('steps.stage', '>=', 1),
        ),
      ),
    )
    .executeTakeFirstOrThrow();
  return Number(held.n);
}

/**
 * Marks every run of other tests as finished, so each test sees only its own ready runs.
 * @returns Once no other run is pending.
 */
async function quiet(): Promise<void> {
  await database()
    .updateTable('runs')
    .set({ ready_at: sql<Date>`now() + interval '1 day'` })
    .where('status', '=', 'pending')
    .execute();
}

describe('claimRuns', () => {
  test('gives two racing claimers disjoint runs, each claimed once with the epoch raised by one', async () => {
    await quiet();
    const projects = await Promise.all([
      seedProject(database()),
      seedProject(database()),
      seedProject(database()),
    ]);
    const runs = await Promise.all(projects.map((project) => seedRun(database(), project)));
    const [first, second] = await Promise.all([seedWorker(database()), seedWorker(database())]);
    const [left, right] = await race(
      database(),
      async (open, meet) => {
        await meet();
        return ok(await claimRuns(open, request(first, 3)));
      },
      async (open, meet) => {
        await meet();
        return ok(await claimRuns(open, request(second, 3)));
      },
    );
    const claimed = [left, right].flatMap((result) =>
      result.ok ? result.value.map((run) => run.fence.runId) : [],
    );
    const epochs = await database()
      .selectFrom('runs')
      .select('epoch')
      .where('id', 'in', runs)
      .execute();
    expect(claimed.toSorted()).toEqual([...runs].toSorted());
    expect(epochs.map((row) => row.epoch)).toEqual([1, 1, 1]);
  });

  test('takes one run per project per pass, rotating after the last project served', async () => {
    await quiet();
    const [low, high] = (
      await Promise.all([seedProject(database()), seedProject(database())])
    ).toSorted();
    const lowProject = projectId.parse(low);
    const highProject = projectId.parse(high);
    await seedRun(database(), lowProject);
    await seedRun(database(), lowProject);
    await seedRun(database(), highProject);
    const worker = await seedWorker(database());
    const firstPass = await transaction(database(), async (open) =>
      ok(await claimRuns(open, request(worker, 10))),
    );
    const secondPass = await transaction(database(), async (open) =>
      ok(await claimRuns(open, { ...request(worker, 1), after: highProject })),
    );
    expect(firstPass.ok && firstPass.value.map((run) => run.projectId)).toEqual([
      lowProject,
      highProject,
    ]);
    expect(secondPass.ok && secondPass.value.map((run) => run.projectId)).toEqual([lowProject]);
  });

  test('never claims a run whose workflow shape this release does not run', async () => {
    await quiet();
    await seedRun(database(), await seedProject(database()));
    const worker = await seedWorker(database());
    const claimed = await transaction(database(), async (open) =>
      ok(
        await claimRuns(open, {
          ...request(worker, 5),
          workflows: [{ name: 'test.flow', fingerprint: 'other' }],
        }),
      ),
    );
    expect(claimed).toEqual({ ok: true, value: [] });
  });

  test('claims a resumed run before an older run never claimed', async () => {
    await quiet();
    const project = await seedProject(database());
    const older = await seedRun(database(), project);
    const resumed = await seedRun(database(), project);
    await database().updateTable('runs').set({ epoch: 3 }).where('id', '=', resumed).execute();
    const worker = await seedWorker(database());
    const claimed = await transaction(database(), async (open) =>
      ok(await claimRuns(open, request(worker, 1))),
    );
    expect(claimed.ok && claimed.value.map((run) => run.fence.runId)).toEqual([resumed]);
    expect(older).not.toBe(resumed);
  });

  test('while new work is paused claims only runs already under way, not even an urgent new one, nor one a deploy adopted before it started, and the waiting ones once resumed', async () => {
    await quiet();
    const project = await seedProject(database());
    const fresh = await seedRun(database(), project);
    await prioritize(fresh, 0);
    const adopted = await seedRun(database(), await seedProject(database()));
    await database().updateTable('runs').set({ epoch: 1 }).where('id', '=', adopted).execute();
    const resumed = await seedRun(database(), project);
    await database().updateTable('runs').set({ epoch: 2 }).where('id', '=', resumed).execute();
    await seedStep(database(), { run_id: resumed, name: 'mark', kind: 'local', status: 'pending' });
    const member = await database()
      .insertInto('members')
      .values({ identity: `pause-${fresh}`, email: 'ops@example.com', display_name: 'Ops' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const by = memberId.parse(member.id);
    await transaction(database(), (open) => pauseWork(open, by, 'Upgrading the database'));
    const worker = await seedWorker(database());
    const claim = () =>
      transaction(database(), async (open) => ok(await claimRuns(open, request(worker, 4))));
    const paused = await claim();
    const second = await claim();
    await transaction(database(), (open) => resumeWork(open, by));
    const after = await claim();
    expect(paused.ok && paused.value.map((run) => run.fence.runId)).toEqual([resumed]);
    expect(second.ok && second.value).toEqual([]);
    expect(after.ok && after.value.map((run) => run.fence.runId).toSorted()).toEqual(
      [fresh, adopted].toSorted(),
    );
  });

  test('while new work is paused claims the runs of every card the pause allows, a retry included, and no other card, nor an allowed card in another project', async () => {
    await quiet();
    const [home, other] = await Promise.all([seedProject(database()), seedProject(database())]);
    const card = `card-${crypto.randomUUID()}`;
    const first = await seedRun(database(), home);
    const retry = await seedRun(database(), home);
    const elsewhere = await seedRun(database(), home);
    const twin = await seedRun(database(), other);
    const second = await seedRun(database(), other);
    const tickets = [
      [first, card],
      [retry, card],
      [elsewhere, `card-${crypto.randomUUID()}`],
      [twin, card],
      [second, `card-${crypto.randomUUID()}`],
    ] as const;
    for (const [run, ticket] of tickets)
      await database().updateTable('runs').set({ ticket }).where('id', '=', run).execute();
    await database()
      .updateTable('runs')
      .set({ retry_of: first, retry_from_stage: 0 })
      .where('id', '=', retry)
      .execute();
    await transaction(database(), (open) => pauseWork(open, null, 'Proving a fix'));
    await transaction(database(), (open) => allowCard(open, null, first));
    await transaction(database(), (open) => allowCard(open, null, second));
    const worker = await seedWorker(database());
    const claim = async () => {
      const claimed = await transaction(database(), async (open) =>
        ok(await claimRuns(open, request(worker, 4))),
      );
      return claimed.ok ? claimed.value.map((run) => run.fence.runId) : [];
    };
    const one = await claim();
    const two = await claim();
    const three = await claim();
    await transaction(database(), (open) => resumeWork(open, null));
    expect(new Set([...one, ...two])).toEqual(new Set([first, retry, second]));
    expect(three).toEqual([]);
  });

  test('claims the card a pause allows until it is taken back, and refuses a missing run, a run without a card, or an allowance with nothing paused', async () => {
    await quiet();
    const project = await seedProject(database());
    const card = `card-${crypto.randomUUID()}`;
    const first = await seedRun(database(), project);
    const later = await seedRun(database(), project);
    const bare = await seedRun(database(), project);
    await database()
      .updateTable('runs')
      .set({ ticket: card })
      .where('id', 'in', [first, later])
      .execute();
    await database().updateTable('runs').set({ ticket: null }).where('id', '=', bare).execute();
    const unpaused = await transaction(database(), (open) => allowCard(open, null, first));
    const unpausedClear = await transaction(database(), (open) => disallowCard(open, null));
    await transaction(database(), (open) => pauseWork(open, null, 'Proving a fix'));
    const missing = await transaction(database(), (open) =>
      allowCard(open, null, runId.parse(crypto.randomUUID())),
    );
    const cardless = await transaction(database(), (open) => allowCard(open, null, bare));
    const missingTakeBack = await transaction(database(), (open) =>
      disallowCard(open, null, runId.parse(crypto.randomUUID())),
    );
    const cardlessTakeBack = await transaction(database(), (open) =>
      disallowCard(open, null, bare),
    );
    const allowed = await transaction(database(), (open) => allowCard(open, null, first));
    const worker = await seedWorker(database());
    const claim = async () => {
      const claimed = await transaction(database(), async (open) =>
        ok(await claimRuns(open, request(worker, 4))),
      );
      return claimed.ok ? claimed.value.map((run) => run.fence.runId) : [];
    };
    const before = await claim();
    const cleared = await transaction(database(), (open) => disallowCard(open, null));
    const after = await claim();
    await transaction(database(), (open) => resumeWork(open, null));
    expect(!unpaused.ok && unpaused.error.code).toBe('error_work_not_paused');
    expect(!unpausedClear.ok && unpausedClear.error.code).toBe('error_work_not_paused');
    expect(!missing.ok && missing.error.code).toBe('error_run_not_found');
    expect(!cardless.ok && cardless.error.code).toBe('error_run_without_card');
    expect(!missingTakeBack.ok && missingTakeBack.error.code).toBe('error_run_not_found');
    expect(!cardlessTakeBack.ok && cardlessTakeBack.error.code).toBe('error_run_without_card');
    expect([allowed.ok, cleared.ok]).toEqual([true, true]);
    expect(before).toEqual([first]);
    expect(after).toEqual([]);
  });

  test('a claim hold still holds the card a pause allows', async () => {
    await quiet();
    const project = await seedProject(database());
    const run = await seedRun(database(), project);
    await database()
      .updateTable('runs')
      .set({ ticket: `card-${crypto.randomUUID()}` })
      .where('id', '=', run)
      .execute();
    await transaction(database(), (open) => pauseWork(open, null, 'Proving a fix'));
    await transaction(database(), (open) => allowCard(open, null, run));
    await transaction(database(), (open) => holdClaims(open, null, 'Deploying'));
    const worker = await seedWorker(database());
    const claim = async () => {
      const claimed = await transaction(database(), async (open) =>
        ok(await claimRuns(open, request(worker, 4))),
      );
      return claimed.ok ? claimed.value.map((each) => each.fence.runId) : [];
    };
    const held = await claim();
    await transaction(database(), (open) => releaseClaims(open, null));
    const released = await claim();
    await transaction(database(), (open) => resumeWork(open, null));
    expect([held, released]).toEqual([[], [run]]);
  });

  test('while claims are held claims nothing, not even a run under way, and claims again once released', async () => {
    await quiet();
    const project = await seedProject(database());
    const fresh = await seedRun(database(), project);
    const resumed = await seedRun(database(), project);
    await database().updateTable('runs').set({ epoch: 2 }).where('id', '=', resumed).execute();
    await seedStep(database(), { run_id: resumed, name: 'mark', kind: 'local', status: 'pending' });
    await transaction(database(), (open) => holdClaims(open, null, 'Deploying'));
    const worker = await seedWorker(database());
    const claim = () =>
      transaction(database(), async (open) => ok(await claimRuns(open, request(worker, 4))));
    const held = await claim();
    await transaction(database(), (open) => releaseClaims(open, null));
    const first = await claim();
    const second = await claim();
    const ids = (claimed: typeof held) =>
      claimed.ok ? claimed.value.map((run) => run.fence.runId) : [];
    expect([ids(held), ids(first), ids(second)]).toEqual([[], [resumed], [fresh]]);
  });

  test.each([
    ['daily', 'day'],
    ['monthly', 'month'],
  ] as const)(
    'under a %s cap claims new runs, at it claims only runs under way, and spend of the last window or a raised cap lets new runs start',
    async (window, unit) => {
      const base = await spendState(database(), { daily: undefined, monthly: undefined });
      const spent = base.ok ? base.value[window].spent : 0;
      await seedSpend(
        database(),
        1_000_000,
        sql<Date>`date_trunc(${unit}, now(), 'UTC') - interval '1 second'`,
      );
      await quiet();
      const [first, second] = await Promise.all([seedProject(database()), seedProject(database())]);
      const worker = await seedWorker(database());
      const claim = (cap: number) =>
        transaction(database(), async (open) =>
          ok(
            await claimRuns(open, {
              ...request(worker, 4),
              spend: { daily: undefined, monthly: undefined, [window]: microUsd.parse(cap) },
            }),
          ),
        );
      const under = await seedRun(database(), first);
      const started = await claim(spent + 1_000_000);
      await seedSpend(database(), 1_000_000, sql<Date>`now()`);
      await quiet();
      const resumed = await seedRun(database(), first);
      await database().updateTable('runs').set({ epoch: 2 }).where('id', '=', resumed).execute();
      await seedStep(database(), {
        run_id: resumed,
        name: 'mark',
        kind: 'local',
        status: 'pending',
      });
      const waiting = await seedRun(database(), second);
      const held = await claim(spent + 1_000_000);
      const raised = await claim(spent + 2_000_000);
      const ids = (claimed: typeof started) =>
        claimed.ok ? claimed.value.map((run) => run.fence.runId) : [];
      expect([ids(started), ids(held), ids(raised)]).toEqual([[under], [resumed], [waiting]]);
    },
  );

  test('claims an urgent run before an older normal one of its project, and a high one before a low one', async () => {
    await quiet();
    const project = await seedProject(database());
    const older = await seedRun(database(), project);
    const low = await seedRun(database(), project);
    const high = await seedRun(database(), project);
    const urgent = await seedRun(database(), project);
    await Promise.all([prioritize(low, 3), prioritize(high, 1), prioritize(urgent, 0)]);
    const worker = await seedWorker(database());
    const order: RunId[] = [];
    for (let pass = 0; pass < 4; pass += 1) {
      const claimed = await transaction(database(), async (open) =>
        ok(await claimRuns(open, request(worker, 1))),
      );
      order.push(...(claimed.ok ? claimed.value.map((run) => run.fence.runId) : []));
    }
    expect(order).toEqual([urgent, high, older, low]);
  });

  test('serves the project with the most urgent run first, and keeps the rotation among projects of equal priority', async () => {
    await quiet();
    const [first, second, third] = (
      await Promise.all([seedProject(database()), seedProject(database()), seedProject(database())])
    )
      .toSorted()
      .map((project) => projectId.parse(project));
    if (first === undefined || second === undefined || third === undefined)
      throw new Error('three projects were not seeded');
    await seedRun(database(), first);
    await seedRun(database(), third);
    await prioritize(await seedRun(database(), second), 0);
    const worker = await seedWorker(database());
    const claim = (after: ProjectId | null) =>
      transaction(database(), async (open) =>
        ok(await claimRuns(open, { ...request(worker, 10), after })),
      );
    const mixed = await claim(null);
    for (const project of [first, second, third])
      await prioritize(await seedRun(database(), project), 1);
    const equal = await claim(first);
    const projects = (claimed: typeof mixed) =>
      claimed.ok ? claimed.value.map((run) => run.projectId) : [];
    expect(projects(mixed)).toEqual([second, first, third]);
    expect(projects(equal)).toEqual([second, third, first]);
  });

  test('keeps the stage cap for urgent runs, taking the most urgent capped run into the free place', async () => {
    await runningRun(database());
    await quiet();
    const held = await heldEarly();
    const [left, right] = await Promise.all([seedProject(database()), seedProject(database())]);
    const normal = await seedRun(database(), left);
    const urgent = await seedRun(database(), right);
    const waiting = await seedRun(database(), right);
    await Promise.all([prioritize(urgent, 0), prioritize(waiting, 0)]);
    const worker = await seedWorker(database());
    const cap = { workflow: 'test.flow', below: 1, limit: held + 1 };
    const claim = () =>
      transaction(database(), async (open) =>
        ok(await claimRuns(open, { ...request(worker, 10), cap })),
      );
    const first = await claim();
    const full = await claim();
    expect(first.ok && first.value.map((run) => run.fence.runId)).toEqual([urgent]);
    expect(full).toEqual({ ok: true, value: [] });
    expect([normal, waiting]).not.toContain(urgent);
  });

  test('journals run_claimed and leases each claimed run with the hash of its token', async () => {
    await quiet();
    const run = await seedRun(database(), await seedProject(database()));
    const worker = await seedWorker(database());
    await transaction(database(), async (open) => ok(await claimRuns(open, request(worker, 1))));
    const lease = await database()
      .selectFrom('leases')
      .select(['epoch', 'worker_id', sql<number>`octet_length(token_hash)`.as('bytes')])
      .where('subject_id', '=', run)
      .executeTakeFirstOrThrow();
    const last = await database()
      .selectFrom('step_events')
      .select(['n', 'type', 'epoch'])
      .where('run_id', '=', run)
      .orderBy('n', 'desc')
      .executeTakeFirstOrThrow();
    expect(lease).toEqual({ epoch: 1, worker_id: worker, bytes: 32 });
    expect(last).toEqual({ n: 2, type: 'run_claimed', epoch: 1 });
  });
});

describe('claim plan', () => {
  test('returns claimed runs in rotation order, resuming after the given project and wrapping', async () => {
    const first = await seedProject(database());
    const second = await seedProject(database());
    const third = await seedProject(database());
    const projects = [first, second, third];
    for (const project of projects) await seedRun(database(), project);
    const worker = await seedWorker(database());
    const claimed = await transaction(database(), async (open) =>
      ok(
        await claimRuns(open, {
          workerId: worker,
          free: 50,
          after: second,
          workflows: [testWorkflow()],
          release,
        }),
      ),
    );
    const order = (claimed.ok ? claimed.value : [])
      .map((run) => run.projectId)
      .filter((project) => projects.includes(project));
    expect(order).toEqual([third, first, second]);
  });

  test('never claims a run a cancel was asked for', async () => {
    const project = await seedProject(database());
    const run = await seedRun(database(), project);
    await database()
      .updateTable('runs')
      .set({ cancel_requested_at: new Date() })
      .where('id', '=', run)
      .execute();
    const claimed = await transaction(database(), async (open) =>
      ok(
        await claimRuns(open, {
          workerId: await seedWorker(database()),
          free: 50,
          after: null,
          workflows: [testWorkflow()],
          release,
        }),
      ),
    );
    expect((claimed.ok ? claimed.value : []).map((claim) => claim.fence.runId)).not.toContain(run);
  });

  test('holds no more runs before a capped stage than the cap allows, counting the ones already held', async () => {
    await runningRun(database());
    await quiet();
    const held = await heldEarly();
    const early = await Promise.all(
      [1, 2, 3].map(async () => seedRun(database(), await seedProject(database()))),
    );
    const later = await seedRun(database(), await seedProject(database()));
    await seedStep(database(), { run_id: later, name: 'mark', kind: 'local', status: 'pending' });
    await database().updateTable('steps').set({ stage: 1 }).where('run_id', '=', later).execute();
    const worker = await seedWorker(database());
    const cap = { workflow: 'test.flow', below: 1, limit: held + 2 };
    const claimed = await transaction(database(), async (open) =>
      ok(await claimRuns(open, { ...request(worker, 10), cap })),
    );
    const ids = claimed.ok ? claimed.value.map((run) => run.fence.runId) : [];
    expect(ids).toContain(later);
    expect(ids.filter((id) => early.includes(id))).toHaveLength(2);
    const full = await transaction(database(), async (open) =>
      ok(await claimRuns(open, { ...request(worker, 10), cap })),
    );
    expect(full).toEqual({ ok: true, value: [] });
  });

  test('passes over a capped run once the cap is full, so its project still gets its run past the capped stage', async () => {
    await runningRun(database());
    await quiet();
    const project = await seedProject(database());
    const waiting = await seedRun(database(), project);
    await database()
      .updateTable('runs')
      .set({ ready_at: new Date(Date.now() - 60_000) })
      .where('id', '=', waiting)
      .execute();
    const later = await seedRun(database(), project);
    await seedStep(database(), { run_id: later, name: 'mark', kind: 'local', status: 'pending' });
    await database().updateTable('steps').set({ stage: 1 }).where('run_id', '=', later).execute();
    const worker = await seedWorker(database());
    const cap = { workflow: 'test.flow', below: 1, limit: 1 };
    const claimed = await transaction(database(), async (open) =>
      ok(await claimRuns(open, { ...request(worker, 10), cap })),
    );
    const ids = claimed.ok ? claimed.value.map((run) => run.fence.runId) : [];
    expect(ids).toContain(later);
    expect(ids).not.toContain(waiting);
  });

  test('claims through runs_claim_index on 100,000 runs, under the triage cap, reading a bounded number of pages', async () => {
    const projects = await Promise.all(Array.from({ length: 20 }, () => seedProject(database())));
    const workflow = testWorkflow();
    const seen = { plan: '' };
    const loaded = await transaction(database(), async (open) => {
      await sql`
        INSERT INTO runs (project_id, workflow, workflow_fingerprint, release, trigger_key, title,
          budget_micro_usd, deadline_at, settings, input, status, finished_at, priority, ready_at)
        SELECT (${projects}::uuid[])[1 + (n / 10) % 20], ${workflow.name}, ${workflow.fingerprint}, ${release},
          'load-' || n, 'Load run', 1000000, now() + interval '1 hour', '{}', '{}',
          CASE WHEN n % 10 = 0 THEN 'pending' ELSE 'succeeded' END,
          CASE WHEN n % 10 = 0 THEN NULL ELSE now() END,
          (n / 200) % 4, now() - n * interval '1 second'
        FROM generate_series(1, 100000) n`.execute(open);
      await sql`ANALYZE runs`.execute(open);
      const plan = await sql<{ 'QUERY PLAN': string }>`EXPLAIN (ANALYZE, BUFFERS) ${claimStatement({
        workerId: workerId.parse(crypto.randomUUID()),
        free: 4,
        after: null,
        workflows: [workflow],
        release,
        cap: { workflow: workflow.name, below: 1, limit: 1000 },
      })}`.execute(open);
      seen.plan = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
      return err('rolled back');
    });
    const buffers = Number(/Buffers: shared hit=(\d+)/.exec(seen.plan)?.[1] ?? Infinity);
    expect(loaded).toEqual({ ok: false, error: 'rolled back' });
    expect(seen.plan).toContain('runs_claim_index');
    expect(seen.plan).toContain('runs_held_index');
    expect(seen.plan).not.toContain('Seq Scan on runs');
    expect(buffers).toBeLessThan(2000);
  });

  test('reaches runs through runs_claim_index and waits through runs_wake_index', async () => {
    const plans = await transaction(database(), async (open) => {
      await sql`SET LOCAL enable_seqscan = off`.execute(open);
      const claimPlan = await sql<{ 'QUERY PLAN': string }>`EXPLAIN ${claimStatement({
        workerId: workerId.parse(crypto.randomUUID()),
        free: 4,
        after: null,
        workflows: [testWorkflow()],
        release,
      })}`.execute(open);
      const wakePlan = await sql<{ 'QUERY PLAN': string }>`
        EXPLAIN SELECT id FROM runs WHERE status = 'waiting' AND wake_at <= now()`.execute(open);
      return ok(
        [claimPlan, wakePlan].map((plan) => plan.rows.map((row) => row['QUERY PLAN']).join('\n')),
      );
    });
    expect(plans.ok && plans.value[0]).toContain('runs_claim_index');
    expect(plans.ok && plans.value[1]).toContain('runs_wake_index');
  });
});
