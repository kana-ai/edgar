import { afterAll, describe, expect, test } from 'bun:test';
import { transaction, type Database } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import type { Usage } from '@edgar/runtime';
import { recordUsage, type UsageLine } from '../../src/budget/usage';
import { newLeaseToken, type Fence } from '../../src/store/leases';
import { runningRun, seedStep } from '../seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(async () => {
  await fresh.drop();
});

const usage: Usage = {
  model: 'claude-sonnet-5-5',
  inputTokens: 1_000,
  outputTokens: 200,
  cacheReadTokens: 5_000,
  cacheWriteTokens: 100,
  complete: true,
};

/**
 * Seeds a running run with one agent step and an open session.
 * @param open The test database.
 * @returns The holder's fence and the session id.
 */
async function sessionRun(
  open: Database,
): Promise<{ readonly fence: Fence; readonly sessionId: string }> {
  const fence = await runningRun(open);
  const step = await seedStep(open, { run_id: fence.runId, name: 'implement', kind: 'agent' });
  const session = await open
    .insertInto('sessions')
    .values({
      run_id: fence.runId,
      step_id: step,
      runtime: 'edgar',
      model: usage.model,
      prefix_sha256: Buffer.alloc(32),
      definition_sha256: Buffer.alloc(32),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { fence, sessionId: session.id };
}

/**
 * Records one line in its own transaction.
 * @param fence The writer's fence.
 * @param line The usage line.
 * @returns The result.
 */
function record(fence: Fence, line: UsageLine) {
  return transaction(database, (open) => recordUsage(open, fence, line));
}

describe('recordUsage', () => {
  test('two writers and a replayed request key leave the spend equal to the sum of the rows', async () => {
    const { fence, sessionId } = await sessionRun(database);
    const keys = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r1', 'r4'];
    const results = await Promise.all(
      keys.map((requestKey) => record(fence, { sessionId, requestKey, usage })),
    );
    const rows = await database
      .selectFrom('usage')
      .select([
        (builder) => builder.fn.sum<string>('cost_micro_usd').as('total'),
        (builder) => builder.fn.countAll<string>().as('count'),
      ])
      .where('run_id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    const run = await database
      .selectFrom('runs')
      .select('spent_micro_usd')
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(results.map((result) => result.ok)).toEqual(keys.map(() => true));
    expect([Number(rows.count), run.spent_micro_usd]).toEqual([6, Number(rows.total)]);
    expect(run.spent_micro_usd).toBe(6 * 4_750);
  });

  test('a model with no price is kept incomplete and costs nothing', async () => {
    const { fence, sessionId } = await sessionRun(database);
    const recorded = await record(fence, {
      sessionId,
      requestKey: 'error-reply',
      usage: { ...usage, model: 'unpriced-model' },
    });
    const row = await database
      .selectFrom('usage')
      .select(['price_id', 'cost_micro_usd', 'complete'])
      .where('session_id', '=', sessionId)
      .executeTakeFirstOrThrow();
    expect(recorded).toMatchObject({ ok: true, value: { spent: 0 } });
    expect(row).toEqual({ price_id: null, cost_micro_usd: 0, complete: false });
  });

  test('a writer without the fence is refused and records nothing', async () => {
    const { fence, sessionId } = await sessionRun(database);
    const stale: Fence = { ...fence, token: newLeaseToken() };
    expect(await record(stale, { sessionId, requestKey: 'r1', usage })).toMatchObject({
      ok: false,
      error: { code: 'error_lease_lost' },
    });
    const rows = await database
      .selectFrom('usage')
      .select('request_key')
      .where('session_id', '=', sessionId)
      .execute();
    const run = await database
      .selectFrom('runs')
      .select('spent_micro_usd')
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect([rows, run.spent_micro_usd]).toEqual([[], 0]);
  });
});
