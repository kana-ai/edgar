import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { microUsd, ok } from '@edgar/core';
import { transaction } from '@edgar/database';
import { race } from '@edgar/database/harness';
import { createRun, type NewRun } from '../../src/store/runs';
import { release, seedProject, testWorkflow } from '../seed';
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
 * A new run for a project and trigger.
 * @param project The project.
 * @param triggerKey The trigger key.
 * @returns The new run.
 */
function newRun(project: NewRun['projectId'], triggerKey: string): NewRun {
  return {
    projectId: project,
    workflow: testWorkflow(),
    release,
    triggerKey,
    title: 'Fix the login page',
    ticket: 'ENG-1',
    requestedBy: null,
    budget: microUsd.parse(2_000_000),
    deadline: new Date(Date.now() + 3_600_000),
    settings: { budget: 2_000_000, models: ['a', 'b'] },
    input: { lines: [1, 2] },
    actor: { kind: 'feeder', id: 'tracker' },
  };
}

describe('createRun', () => {
  test('makes one run when two creates with the same trigger race, and the loser sees it as not created', async () => {
    const project = await seedProject(database());
    const [first, second] = await race(
      database(),
      async (open, meet) => {
        await meet();
        return { ok: true, value: await createRun(open, newRun(project, 'ENG-1')) };
      },
      async (open, meet) => {
        await meet();
        return { ok: true, value: await createRun(open, newRun(project, 'ENG-1')) };
      },
    );
    const created = [first, second]
      .map((result) => (result.ok ? String(result.value.created) : 'failed'))
      .toSorted((left, right) => left.localeCompare(right));
    const runs = await database()
      .selectFrom('runs')
      .select('id')
      .where('project_id', '=', project)
      .execute();
    expect(created).toEqual(['false', 'true']);
    expect(runs).toHaveLength(1);
  });

  test('stores the input and frozen settings with the pending run, and run_created is event 1', async () => {
    const project = await seedProject(database());
    const result = await transaction(database(), async (open) =>
      ok(await createRun(open, newRun(project, 'ENG-2'))),
    );
    const run = await database()
      .selectFrom('runs')
      .select(['status', 'input', 'settings', 'event_count', 'epoch'])
      .where('project_id', '=', project)
      .executeTakeFirstOrThrow();
    const events = await database()
      .selectFrom('step_events')
      .innerJoin('runs', 'runs.id', 'step_events.run_id')
      .select(['step_events.n', 'step_events.type', 'step_events.actor_kind'])
      .where('runs.project_id', '=', project)
      .execute();
    expect(result).toMatchObject({
      ok: true,
      value: { created: true, status: 'pending', epoch: 0 },
    });
    expect(run).toEqual({
      status: 'pending',
      input: { lines: [1, 2] },
      settings: { budget: 2_000_000, models: ['a', 'b'] },
      event_count: 1,
      epoch: 0,
    });
    expect(events).toEqual([{ n: 1, type: 'run_created', actor_kind: 'feeder' }]);
  });

  test('stores a run normal by default, with the priority it is given, and a retry with the priority of the run it retries', async () => {
    const project = await seedProject(database());
    const create = (run: NewRun) =>
      transaction(database(), async (open) => ok(await createRun(open, run)));
    const plain = await create(newRun(project, 'ENG-3'));
    const urgent = await create({ ...newRun(project, 'ENG-4'), priority: 'urgent' });
    const low = await create({ ...newRun(project, 'ENG-5'), priority: 'low' });
    if (!urgent.ok) throw new Error(urgent.error.code);
    const retry = await create({
      ...newRun(project, 'ENG-4:retry'),
      retry: { of: urgent.value.runId, fromStage: 0 },
    });
    const rows = await database()
      .selectFrom('runs')
      .select(['trigger_key', 'priority'])
      .where('project_id', '=', project)
      .orderBy('trigger_key')
      .execute();
    expect([plain.ok, low.ok, retry.ok]).toEqual([true, true, true]);
    expect(rows).toEqual([
      { trigger_key: 'ENG-3', priority: 2 },
      { trigger_key: 'ENG-4', priority: 0 },
      { trigger_key: 'ENG-4:retry', priority: 0 },
      { trigger_key: 'ENG-5', priority: 3 },
    ]);
  });
});
