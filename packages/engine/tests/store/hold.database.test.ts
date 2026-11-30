import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { memberId, ok, type WorkerId } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase, race, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { claimRuns, type ClaimRequest } from '../../src/store/claim';
import { holdClaims, holdState, releaseClaims } from '../../src/store/hold';
import { release, runningRun, seedProject, seedRun, seedWorker, testWorkflow } from '../seed';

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
 * @returns The claim request.
 */
function request(workerId: WorkerId): ClaimRequest {
  return { workerId, free: 4, after: null, workflows: [testWorkflow()], release };
}

/**
 * Waits until some session waits for an advisory lock, for at most two seconds.
 * @returns Whether one did.
 */
async function lockWaited(): Promise<boolean> {
  for (let tries = 0; tries < 100; tries += 1) {
    const found = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`.execute(
      database(),
    );
    if ((found.rows[0]?.n ?? 0) > 0) return true;
    await Bun.sleep(20);
  }
  return false;
}

describe('claim holds', () => {
  test('holds and releases as the application role, which may change only the release columns', async () => {
    const asApplication = (body: Parameters<typeof transaction>[1]) =>
      transaction(database(), async (open) => {
        await sql`SET LOCAL ROLE edgar_application`.execute(open);
        return body(open);
      });
    const held = await asApplication((open) => holdClaims(open, null, 'Deploying'));
    const released = await asApplication((open) => releaseClaims(open, null));
    expect([held, released]).toEqual([ok(undefined), ok(undefined)]);
  });

  test('gives up with error_claims_busy when a claim pass stays open past the wait', async () => {
    const worker = await seedWorker(database());
    const ended = Promise.withResolvers<void>();
    const [, held] = await race(
      database(),
      async (open, meet) => {
        await claimRuns(open, request(worker));
        await meet();
        await ended.promise;
        return ok(undefined);
      },
      async (open, meet) => {
        await meet();
        return holdClaims(open, null, 'Deploying').finally(ended.resolve);
      },
    );
    expect(held).toMatchObject({ ok: false, error: { code: 'error_claims_busy' } });
  });

  test('waits for a claim pass under way, and the next pass claims nothing', async () => {
    const worker = await seedWorker(database());
    await seedRun(database(), await seedProject(database()));
    const [claimed, held] = await race(
      database(),
      async (open, meet) => {
        const runs = await claimRuns(open, request(worker));
        await meet();
        return ok({ runs: runs.length, waited: await lockWaited() });
      },
      async (open, meet) => {
        await meet();
        return holdClaims(open, null, 'Deploying');
      },
    );
    await seedRun(database(), await seedProject(database()));
    const after = await transaction(database(), async (open) =>
      ok((await claimRuns(open, request(worker))).length),
    );
    await transaction(database(), (open) => releaseClaims(open, null));
    expect([claimed, held, after]).toEqual([ok({ runs: 1, waited: true }), ok(undefined), ok(0)]);
  });

  test('hold, a second hold, release and a second release, with who, why and the runs still going', async () => {
    const row = await database()
      .insertInto('members')
      .values({ identity: 'id-ada', email: 'ada@example.com', display_name: 'Ada' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const ada = memberId.parse(row.id);
    const before = (await holdState(database())).active;
    await runningRun(database());
    const first = await transaction(database(), (open) => holdClaims(open, ada, 'Deploying'));
    const again = await transaction(database(), (open) => holdClaims(open, null, null));
    const during = await holdState(database());
    const released = await transaction(database(), (open) => releaseClaims(open, null));
    const twice = await transaction(database(), (open) => releaseClaims(open, null));
    const after = await holdState(database());
    expect([first.ok, again, during, released.ok, twice, after]).toMatchObject([
      true,
      { ok: false, error: { code: 'error_claims_held', kind: 'conflict' } },
      { open: { by: 'Ada', reason: 'Deploying' }, active: before + 1 },
      true,
      { ok: false, error: { code: 'error_claims_not_held', kind: 'not_found' } },
      { open: undefined, active: before + 1 },
    ]);
  });

  test("names the server for a hold through the server's own command line, with no reason", async () => {
    await transaction(database(), (open) => holdClaims(open, null, null));
    const state = await holdState(database());
    await transaction(database(), (open) => releaseClaims(open, null));
    expect(state.open).toMatchObject({ by: 'the server', reason: null });
  });
});
