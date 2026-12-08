import { WorkspaceFile, type Workspace } from '@edgar/configuration';
import { jsonb, type Database } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { checkBaseFailures } from '../../src/checks/base';
import { checkUnproved } from '../../src/checks/proof';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

const workspace: Workspace = {
  root: '/w',
  file: WorkspaceFile.parse({ workspace: { name: 'team' } }),
  projects: [],
};
const day = 86_400_000;

/**
 * Inserts a project.
 * @param database The test database.
 * @param slug The project's slug and name.
 * @returns The project id.
 */
async function seedProject(database: Database, slug: string): Promise<string> {
  const row = await database
    .insertInto('projects')
    .values({ slug, name: slug, path: `projects/${slug}`, config_digest: 'digest' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Inserts a run of a project made some days ago, with one finished `verify` step whose output holds the checks.
 * @param project The project id.
 * @param daysAgo How many days ago the run started and verified.
 * @param checks The checks the step stored.
 * @returns Nothing.
 */
async function seedVerify(
  project: string,
  daysAgo: number,
  checks: Record<string, string | number | boolean>[],
  verdict = 'passed',
): Promise<void> {
  const at = new Date(Date.now() - daysAgo * day);
  const run = await fresh.database
    .insertInto('runs')
    .values({
      project_id: project,
      workflow: 'card.to-pr',
      workflow_fingerprint: 'fingerprint',
      release: 'release',
      trigger_key: crypto.randomUUID(),
      title: 'A run',
      budget_micro_usd: 5_000_000,
      deadline_at: new Date(at.getTime() + day),
      settings: jsonb({}),
      input: jsonb({}),
      created_at: at,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await fresh.database
    .insertInto('steps')
    .values({
      run_id: run.id,
      name: 'verify',
      seq: 1,
      stage: 4,
      kind: 'local',
      display: 'tool',
      max_attempts: 4,
      status: 'succeeded',
      started_at: at,
      finished_at: at,
      output: jsonb({ verify: { verdict, checks } }),
    })
    .execute();
}

const web = await seedProject(fresh.database, 'web');
const api = await seedProject(fresh.database, 'api');
const suites = {
  name: 'suites',
  verdict: 'failed',
  exitCode: 1,
  failsOnBase: true,
  baseLines: '`FAILED 1 of 12 suites: perf/tests`',
};
await seedVerify(web, 3, [suites, { name: 'lint', verdict: 'passed', exitCode: 0 }]);
await seedVerify(web, 1, [suites]);
await seedVerify(web, 9, [{ ...suites, name: 'types' }]);
await seedVerify(api, 2, [
  { name: 'unit', verdict: 'failed', exitCode: 1, failsOnBaseDifferently: true },
  { name: 'build', verdict: 'failed', exitCode: 2 },
]);

describe('checkBaseFailures on a real database', () => {
  test('warns about each project check that failed on its base commit within 7 days, never about an older one or a check that passed or failed only on the change', async () => {
    const checks = await checkBaseFailures(workspace, { EDGAR_DATABASE_URL: fresh.url });
    expect(checks.map((check) => [check.status, check.code])).toEqual([
      ['warn', 'error_project_check_fails_on_base'],
      ['warn', 'error_project_check_fails_on_base'],
    ]);
    expect(checks[0]?.detail).toStartWith('Project web: the check suites fails on the base commit');
    expect(checks[0]?.detail).toEndWith('with `FAILED 1 of 12 suites: perf/tests`.');
    expect(checks[1]?.detail).toStartWith('Project api: the check unit fails on the base commit');
    expect(checks[1]?.detail).toEndWith('with no lines kept.');
    expect(checks.map((check) => check.detail).join('\n')).not.toMatch(/types|lint|build/);
  });
});

describe('checkUnproved on a real database', () => {
  test('warns about a project more than half of whose verified runs proved nothing, and only that one', async () => {
    const jobs = await seedProject(fresh.database, 'jobs');
    await seedVerify(jobs, 1, [], 'no_checks');
    await seedVerify(jobs, 2, [], 'no_checks');
    await seedVerify(jobs, 3, [{ name: 'unit', verdict: 'passed', exitCode: 0 }], 'unproved');
    await seedVerify(jobs, 4, [{ name: 'unit', verdict: 'passed', exitCode: 0 }]);
    await seedVerify(api, 5, [], 'no_checks');
    const checks = await checkUnproved(workspace, { EDGAR_DATABASE_URL: fresh.url });
    expect(checks).toMatchObject([{ status: 'warn', code: 'error_project_mostly_unproved' }]);
    expect(checks[0]?.detail).toStartWith('Project jobs: 3 of its last 4 runs');
  });
});
