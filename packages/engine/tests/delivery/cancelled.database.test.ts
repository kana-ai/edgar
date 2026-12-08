import { afterAll, describe, expect, test } from 'bun:test';
import { memberId, ok, type MemberId, type RunId } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { cancelledOf, type Cancelled } from '../../src/delivery/cancelled';
import { release, seedProject, seedRun } from '../seed';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

/**
 * Inserts a person.
 * @param name Their identity, display name and the start of their email.
 * @returns Their member id.
 */
async function personNamed(name: string): Promise<MemberId> {
  const row = await fresh.database
    .insertInto('members')
    .values({ identity: name, email: `${name.toLowerCase()}@example.com`, display_name: name })
    .returning('id')
    .executeTakeFirstOrThrow();
  return memberId.parse(row.id);
}

/**
 * Writes one cancel entry to a run's journal.
 * @param run The run.
 * @param entry Its number, type, actor and data.
 * @returns Once written.
 */
async function journal(
  run: RunId,
  entry: {
    readonly n: number;
    readonly type: 'run_cancel_requested' | 'run_cancelled';
    readonly kind: 'member' | 'feeder' | 'worker';
    readonly id: string;
    readonly data: Record<string, string | boolean>;
  },
): Promise<void> {
  await fresh.database
    .insertInto('step_events')
    .values({
      run_id: run,
      n: entry.n,
      epoch: 0,
      type: entry.type,
      actor_kind: entry.kind,
      actor_id: entry.id,
      release,
      data: JSON.stringify(entry.data),
    })
    .execute();
}

/**
 * Reads why a run was cancelled.
 * @param run The run.
 * @returns Who cancelled it, and whether quietly.
 */
async function why(run: RunId): Promise<Cancelled> {
  const read = await transaction(fresh.database, async (open) => ok(await cancelledOf(open, run)));
  if (!read.ok) throw new Error(`the read failed: ${read.error.code}`);
  return read.value;
}

/**
 * Seeds a run.
 * @returns The run.
 */
async function aRun(): Promise<RunId> {
  return seedRun(fresh.database, await seedProject(fresh.database));
}

describe('cancelledOf', () => {
  test('a step that declined the run cancelled it, whoever is in its journal', async () => {
    const run = await aRun();
    await fresh.database
      .updateTable('runs')
      .set({
        failure: jsonb({ code: 'error_flow_declined', message: 'The card asks for no change' }),
      })
      .where('id', '=', run)
      .execute();
    await journal(run, { n: 900, type: 'run_cancelled', kind: 'feeder', id: 'tracker', data: {} });
    expect(await why(run)).toEqual({ by: 'step', quiet: false });
  });

  test('a member who cancelled the run is its canceller', async () => {
    const ed = await personNamed('Ed');
    const run = await aRun();
    await journal(run, {
      n: 900,
      type: 'run_cancelled',
      kind: 'member',
      id: ed,
      data: { reason: 'no longer needed' },
    });
    expect(await why(run)).toEqual({ by: 'member', quiet: false });
  });

  test('a member who stopped a running run is the canceller, not the worker that stopped it after', async () => {
    const cy = await personNamed('Cy');
    const run = await aRun();
    await journal(run, { n: 900, type: 'run_cancel_requested', kind: 'member', id: cy, data: {} });
    await journal(run, {
      n: 901,
      type: 'run_cancelled',
      kind: 'worker',
      id: 'worker-1',
      data: { step: 'plan' },
    });
    expect(await why(run)).toEqual({ by: 'member', quiet: false });
  });

  test('a feeder that cancelled the run did so because its card was closed where it came from', async () => {
    const run = await aRun();
    await journal(run, {
      n: 900,
      type: 'run_cancelled',
      kind: 'feeder',
      id: 'tracker',
      data: { reason: 'The card was closed upstream.' },
    });
    expect(await why(run)).toEqual({ by: 'feeder', quiet: false });
  });

  test('a member who asked to stop a running run quietly is read as quiet, whoever stopped it after', async () => {
    const di = await personNamed('Di');
    const run = await aRun();
    await journal(run, {
      n: 900,
      type: 'run_cancel_requested',
      kind: 'member',
      id: di,
      data: { reason: 'old run', quiet: true },
    });
    await journal(run, {
      n: 901,
      type: 'run_cancelled',
      kind: 'worker',
      id: 'worker-1',
      data: { step: 'plan' },
    });
    expect((await why(run)).quiet).toBe(true);
  });

  test('a run with no member or feeder in its journal was cancelled by the engine', async () => {
    expect(await why(await aRun())).toEqual({ by: 'engine', quiet: false });
  });
});
