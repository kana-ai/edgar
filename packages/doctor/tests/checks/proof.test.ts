import { WorkspaceFile, type Workspace } from '@edgar/configuration';
import { err, ok, problem } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { checkUnproved } from '../../src/checks/proof';
import { errors } from '../../src/error';

const workspace: Workspace = {
  root: '/w',
  file: WorkspaceFile.parse({ workspace: { name: 'team' } }),
  projects: [],
};
const environment = { EDGAR_DATABASE_URL: 'postgres://edgar:edgar@127.0.0.1:5432/edgar' };

describe('checkUnproved', () => {
  test('warns once for each project whose recent verified runs mostly proved nothing', async () => {
    const read = () => Promise.resolve(ok([{ project: 'web', runs: 20, unproved: 14 }]));
    const checks = await checkUnproved(workspace, environment, read);
    expect(checks).toMatchObject([{ status: 'warn', code: 'error_project_mostly_unproved' }]);
    expect(checks[0]?.detail).toContain('Project web: 14 of its last 20 runs');
  });

  test('passes when no project is mostly unproved', async () => {
    const checks = await checkUnproved(workspace, environment, () => Promise.resolve(ok([])));
    expect(checks.map((check) => check.status)).toEqual(['pass']);
  });

  test('skips, and never fails the report, when the database cannot be read or was never migrated', async () => {
    const failed = () =>
      Promise.resolve(err([problem(errors, 'error_database_url_unset', { variable: 'URL' })]));
    const unmigrated = () => Promise.resolve(ok(undefined));
    for (const read of [failed, unmigrated])
      expect((await checkUnproved(workspace, environment, read))[0]?.status).toBe('skip');
    expect((await checkUnproved(undefined, environment))[0]?.status).toBe('skip');
    expect((await checkUnproved(workspace, {}))[0]?.status).toBe('skip');
  });
});
