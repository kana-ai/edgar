import { WorkspaceFile, type Workspace } from '@edgar/configuration';
import { err, ok, problem } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { checkBaseFailures } from '../../src/checks/base';
import { errors } from '../../src/error';

const workspace: Workspace = {
  root: '/w',
  file: WorkspaceFile.parse({ workspace: { name: 'team' } }),
  projects: [],
};
const environment = { EDGAR_DATABASE_URL: 'postgres://edgar:edgar@127.0.0.1:5432/edgar' };
const suites = {
  project: 'web',
  check: 'suites',
  lines: '`FAILED 1 of 12 suites: perf/tests`',
  first: '2026-12-01 09:30',
  last: '2026-12-07 19:31',
};

describe('checkBaseFailures', () => {
  test('warns once for each project check that failed on its base commit, with its lines', async () => {
    const read = () => Promise.resolve(ok([suites, { ...suites, project: 'api', check: 'lint' }]));
    const checks = await checkBaseFailures(workspace, environment, read);
    expect(checks.map((check) => [check.status, check.code])).toEqual([
      ['warn', 'error_project_check_fails_on_base'],
      ['warn', 'error_project_check_fails_on_base'],
    ]);
    expect(checks[0]?.detail).toBe(
      'Project web: the check suites fails on the base commit, so it tests no change; first seen 2026-12-01 09:30 UTC, last seen 2026-12-07 19:31 UTC in the last 7 days, with `FAILED 1 of 12 suites: perf/tests`.',
    );
  });

  test('passes when no project check failed on its base commit', async () => {
    const checks = await checkBaseFailures(workspace, environment, () => Promise.resolve(ok([])));
    expect(checks.map((check) => check.status)).toEqual(['pass']);
  });

  test('skips, and never fails the report, when the database cannot be read or was never migrated', async () => {
    const failed = () =>
      Promise.resolve(err([problem(errors, 'error_database_url_unset', { variable: 'URL' })]));
    const unmigrated = () => Promise.resolve(ok(undefined));
    for (const read of [failed, unmigrated])
      expect((await checkBaseFailures(workspace, environment, read))[0]?.status).toBe('skip');
    expect((await checkBaseFailures(undefined, environment))[0]?.status).toBe('skip');
    expect((await checkBaseFailures(workspace, {}))[0]?.status).toBe('skip');
  });
});
