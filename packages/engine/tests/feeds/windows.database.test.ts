import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { microUsd } from '@edgar/core';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { startWindows } from '../../src/feeds/windows';
import { release, seedProject, testWorkflow } from '../seed';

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

describe('startWindows', () => {
  test('starts one run per schedule and window, and none again within the same window', async () => {
    const projectId = await seedProject(database());
    const workflow = testWorkflow();
    const schedules = [
      { projectId, workflow, source: 'docker', tracker: 'linear', everyMinutes: 30 },
      { projectId, workflow, source: 'cloud', tracker: 'linear', everyMinutes: 60 },
    ];
    const options = {
      release,
      budget: microUsd.parse(1_000_000),
      deadlineSeconds: 3600,
    };
    const at = (now: string) =>
      startWindows(database(), schedules, { ...options, now: new Date(now) });
    expect(await at('2026-11-28T05:47:00.000Z')).toEqual({ ok: true, value: 2 });
    expect(await at('2026-11-28T05:59:00.000Z')).toEqual({ ok: true, value: 0 });
    expect(await at('2026-11-28T06:02:00.000Z')).toEqual({ ok: true, value: 2 });
    const keys = await database()
      .selectFrom('runs')
      .select('trigger_key')
      .where('project_id', '=', projectId)
      .orderBy('trigger_key')
      .execute();
    expect(keys.map((row) => row.trigger_key)).toEqual([
      'investigate:cloud:2026-11-28T05:00:00.000Z',
      'investigate:cloud:2026-11-28T06:00:00.000Z',
      'investigate:docker:2026-11-28T05:30:00.000Z',
      'investigate:docker:2026-11-28T06:00:00.000Z',
    ]);
  });
});
