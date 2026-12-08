import { afterAll, describe, expect, test } from 'bun:test';
import { resolveModes } from '@edgar/agents';
import { ProjectFile } from '@edgar/configuration';
import { cardWorkflow, pullReviewWorkflow } from '@edgar/extension-workflows';
import { runId as runIdSchema } from '@edgar/core';
import { jsonb } from '@edgar/database';
import { unitSandbox } from '@edgar/runtime';
import { freshDatabase } from '@edgar/database/harness';
import {
  modeOf,
  pricedModels,
  repositoryNameOf,
  repositoryOf,
  spendOf,
} from '../../src/process/sessions';
import { seedProject, seedRun } from '../handlers/seed';

const fresh = await freshDatabase();

/**
 * Lists one workspace project of the given name, with one repository.
 * @param name The project's name.
 * @returns The projects.
 */
function projectsNamed(name: string) {
  const file = ProjectFile.parse({
    project: { name },
    repositories: [{ url: `https://example.com/acme/${name}.git` }],
  });
  return [{ folder: `/w/projects/${name}`, file }];
}

afterAll(async () => {
  await fresh.drop();
});

const web = {
  folder: '/w/projects/web',
  file: ProjectFile.parse({
    project: { name: 'web' },
    repositories: [{ url: 'https://github.com/octo/web.git', branch: 'trunk' }],
    checks: [{ name: 'unit-tests', run: 'bun test', cwd: 'web' }],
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
    const find = repositoryOf(fresh.database, [web], undefined);
    expect(await find(run)).toEqual({
      ok: true,
      value: {
        repository: { name: 'octo/web', url: 'https://github.com/octo/web.git' },
        base: 'trunk',
        project: 'web',
        checks: [{ run: 'bun test', cwd: 'web' }],
        allowInstalls: false,
        stages: {},
      },
    });
    expect(await find(lonely)).toMatchObject({
      ok: false,
      error: { code: 'error_run_not_found' },
    });
  });

  test("reads the commit a run's item was seen on, and leaves out a value that is not a commit id", async () => {
    const project = await seedProject(fresh.database, 'seen');
    const seen = await seedRun(fresh.database, project, {
      input: { item: { seenCommit: 'abc1234'.padEnd(40, '0') } },
    });
    const odd = await seedRun(fresh.database, project, {
      input: { item: { seenCommit: 'main' } },
    });
    const find = repositoryOf(
      fresh.database,
      [
        {
          folder: '/w/projects/seen',
          file: ProjectFile.parse({
            project: { name: 'seen' },
            repositories: [{ url: 'https://example.com/acme/seen.git', branch: 'trunk' }],
          }),
        },
      ],
      undefined,
    );
    expect(await find(runIdSchema.parse(seen))).toMatchObject({
      ok: true,
      value: { base: 'trunk', seenCommit: 'abc1234'.padEnd(40, '0') },
    });
    const found = await find(runIdSchema.parse(odd));
    expect(found.ok ? 'seenCommit' in found.value : undefined).toBe(false);
  });

  test('names the checkout of the run a retry from a stage past the checkout retried, and none for any other run or under a sandbox that does not protect checkout history', async () => {
    const project = await seedProject(fresh.database, 'retried');
    const first = await seedRun(fresh.database, project);
    const input = {
      slot: { path: `/srv/slots/${first}`, base: 'a'.repeat(40), saved: 'b'.repeat(40) },
    };
    const later = await seedRun(fresh.database, project, {
      input,
      workflow: cardWorkflow,
      retry_of: first,
      retry_from_stage: 4,
    });
    const fresher = await seedRun(fresh.database, project, {
      input: { item: {} },
      retry_of: first,
      retry_from_stage: 0,
    });
    const named = await seedRun(fresh.database, project, { input });
    const projects = [
      {
        folder: '/w/projects/retried',
        file: ProjectFile.parse({
          project: { name: 'retried' },
          repositories: [{ url: 'https://example.com/acme/retried.git' }],
        }),
      },
    ];
    const find = repositoryOf(fresh.database, projects, unitSandbox);
    expect(await find(runIdSchema.parse(later))).toMatchObject({
      ok: true,
      value: { checkout: first, resumeAt: 'b'.repeat(40) },
    });
    for (const run of [fresher, named, first]) {
      const found = await find(runIdSchema.parse(run));
      expect(found.ok ? 'checkout' in found.value : undefined).toBe(false);
    }
    for (const sandbox of [undefined, { protectsCheckoutHistory: false }]) {
      const found = await repositoryOf(fresh.database, projects, sandbox)(runIdSchema.parse(later));
      expect(found.ok ? 'checkout' in found.value : undefined).toBe(false);
    }
  });

  test("opens a replay's sessions at the base its input is pinned to, and a real run's at the configured branch", async () => {
    const project = await seedProject(fresh.database, 'pinned');
    const pinned = 'b'.repeat(40);
    const replay = await seedRun(fresh.database, project, {
      input: { base: pinned },
      settings: { replay: crypto.randomUUID() },
    });
    const real = await seedRun(fresh.database, project, { input: { base: pinned } });
    const find = repositoryOf(
      fresh.database,
      [
        {
          folder: '/w/projects/pinned',
          file: ProjectFile.parse({
            project: { name: 'pinned' },
            repositories: [{ url: 'https://example.com/acme/pinned.git', branch: 'trunk' }],
          }),
        },
      ],
      undefined,
    );
    expect(await find(runIdSchema.parse(replay))).toMatchObject({
      ok: true,
      value: { base: pinned },
    });
    expect(await find(runIdSchema.parse(real))).toMatchObject({
      ok: true,
      value: { base: 'trunk' },
    });
  });

  test('takes the checkout of a retry from the checks as it is when its stage saved no round yet', async () => {
    const project = await seedProject(fresh.database, 'unsaved');
    const first = await seedRun(fresh.database, project);
    const retry = await seedRun(fresh.database, project, {
      input: { slot: { path: `/srv/slots/${first}`, base: 'a'.repeat(40) } },
      workflow: cardWorkflow,
      retry_of: first,
      retry_from_stage: 4,
    });
    const found = await repositoryOf(
      fresh.database,
      projectsNamed('unsaved'),
      unitSandbox,
    )(runIdSchema.parse(retry));
    expect(found).toMatchObject({ ok: true, value: { checkout: first } });
    expect(found.ok ? 'resumeAt' in found.value : undefined).toBe(false);
  });

  test('gives a retry of another workflow from its own checks a fresh checkout, such as one of pr.review', async () => {
    const project = await seedProject(fresh.database, 'pulled');
    const first = await seedRun(fresh.database, project, { workflow: pullReviewWorkflow });
    const retry = await seedRun(fresh.database, project, {
      input: { slot: { path: `/srv/slots/${first}`, base: 'a'.repeat(40), saved: 'b'.repeat(40) } },
      workflow: pullReviewWorkflow,
      retry_of: first,
      retry_from_stage: 4,
    });
    const found = await repositoryOf(
      fresh.database,
      projectsNamed('pulled'),
      unitSandbox,
    )(runIdSchema.parse(retry));
    expect(found.ok ? 'checkout' in found.value : undefined).toBe(false);
  });

  test('gives a retry from a stage after the review a fresh checkout, since what it pushed was never saved there', async () => {
    const project = await seedProject(fresh.database, 'pushed');
    const first = await seedRun(fresh.database, project);
    const slot = { path: `/srv/slots/${first}`, base: 'a'.repeat(40), saved: 'b'.repeat(40) };
    const find = repositoryOf(fresh.database, projectsNamed('pushed'), unitSandbox);
    for (const stage of [6, 7, 8]) {
      const retry = await seedRun(fresh.database, project, {
        input: { slot },
        workflow: cardWorkflow,
        retry_of: first,
        retry_from_stage: stage,
      });
      const found = await find(runIdSchema.parse(retry));
      expect(found.ok ? 'checkout' in found.value : undefined).toBe(false);
    }
  });

  test('reads the mode a run was started in with the tools the workspace gives it, and refuses a run that is gone or whose mode is unknown', async () => {
    const project = await seedProject(fresh.database, 'moded');
    const outside = await seedRun(fresh.database, project);
    const strange = await seedRun(fresh.database, project);
    for (const [run, settings] of [
      [outside, { mode: 'feeder_outside', feed: 'github' }],
      [strange, { mode: 'root' }],
    ] as const)
      await fresh.database
        .updateTable('runs')
        .set({ settings: jsonb(settings) })
        .where('id', '=', run)
        .execute();
    const modes = resolveModes({ feeder_outside: ['fs.read'] });
    if (!modes.ok) throw new Error('the modes did not resolve');
    const mode = modeOf(fresh.database, modes.value);
    expect(await mode(runIdSchema.parse(outside))).toEqual({
      ok: true,
      value: { mode: 'feeder_outside', allowed: ['fs.read'] },
    });
    expect(await mode(runIdSchema.parse(strange))).toMatchObject({
      ok: false,
      error: { code: 'error_run_mode_unknown' },
    });
    expect(await mode(runIdSchema.parse(crypto.randomUUID()))).toMatchObject({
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
