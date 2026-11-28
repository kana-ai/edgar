import { afterAll, describe, expect, test } from 'bun:test';
import { ProjectFile } from '@edgar/configuration';
import { runId as runIdSchema } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { pricedModels, repositoryNameOf, repositoryOf, spendOf } from '../../src/process/sessions';
import { seedProject, seedRun } from '../handlers/seed';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

const web = {
  folder: '/w/projects/web',
  file: ProjectFile.parse({
    project: { name: 'web' },
    repositories: [{ url: 'https://github.com/octo/web.git', branch: 'trunk' }],
  }),
};

describe('the sessions wiring', () => {
  test('names a repository by its owner and name, without .git', () => {
    expect(repositoryNameOf('https://github.com/octo/web.git')).toBe('octo/web');
    expect(repositoryNameOf('https://gitlab.example.com/group/sub/api')).toBe('group/sub/api');
  });

  test("finds a run's repository from its project, and refuses a run with none", async () => {
    const run = runIdSchema.parse(
      await seedRun(fresh.database, await seedProject(fresh.database, 'web')),
    );
    const lonely = runIdSchema.parse(
      await seedRun(fresh.database, await seedProject(fresh.database, 'gone')),
    );
    const find = repositoryOf(fresh.database, [web]);
    expect(await find(run)).toEqual({
      ok: true,
      value: {
        repository: { name: 'octo/web', url: 'https://github.com/octo/web.git' },
        base: 'trunk',
        project: 'web',
      },
    });
    expect(await find(lonely)).toMatchObject({
      ok: false,
      error: { code: 'error_run_not_found' },
    });
  });

  test("reads a run's spend, and refuses an unknown run", async () => {
    const run = await seedRun(fresh.database, await seedProject(fresh.database, 'spent'));
    await fresh.database
      .updateTable('runs')
      .set({ spent_micro_usd: 4200 })
      .where('id', '=', run)
      .execute();
    const spend = spendOf(fresh.database);
    expect(await spend(runIdSchema.parse(run))).toEqual({ ok: true, value: 4200 });
    expect(await spend(runIdSchema.parse(crypto.randomUUID()))).toMatchObject({
      ok: false,
      error: { code: 'error_run_not_found' },
    });
  });

  test('knows the models with a price in force, and not one priced only in the future', async () => {
    const row = {
      input_micro_usd_per_mtok: 1,
      output_micro_usd_per_mtok: 1,
      cache_read_micro_usd_per_mtok: 1,
      cache_write_micro_usd_per_mtok: 1,
      source: 'https://example.com/prices',
    };
    await fresh.database
      .insertInto('prices')
      .values([
        { ...row, model: 'priced-now', effective_at: new Date('2026-01-01T00:00:00Z') },
        { ...row, model: 'priced-later', effective_at: new Date('2999-01-01T00:00:00Z') },
      ])
      .execute();
    const models = await pricedModels(fresh.database);
    expect(models.ok && models.value.has('priced-now')).toBe(true);
    expect(models.ok && models.value.has('priced-later')).toBe(false);
  });
});
