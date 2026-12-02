import { ProjectFile, WorkspaceFile, type Workspace } from '@edgar/configuration';
import { err, ok } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { runDoctor } from '../../src/checks/run';
import { formatReport } from '../../src/report/format';

const workspace: Workspace = {
  root: '/nowhere',
  file: WorkspaceFile.parse({ workspace: { name: 'team' } }),
  projects: [],
};
const noHost = (): undefined => undefined;
const loadWorkspace = () => Promise.resolve(ok(workspace));
const loadConfiguration = () => Promise.resolve(ok({ found: false, extensions: [], mounts: [] }));
const inspect = () =>
  Promise.resolve(
    ok({
      majorVersion: 18,
      extensions: [{ name: 'pg_search', version: '0.27.0', installed: true }],
    }),
  );

describe('runDoctor', () => {
  test('passes with a workspace and a good database', async () => {
    const environment = {
      EDGAR_DATABASE_URL: 'postgres://edgar:edgar@127.0.0.1:1/edgar',
      EDGAR_APPLICATION_DATABASE_URL: 'postgres://edgar_application:app@127.0.0.1:1/edgar',
    };
    const doctor = await runDoctor('/nowhere', environment, noHost, {
      loadWorkspace,
      loadConfiguration,
      inspect,
    });
    expect(doctor.ok).toBe(true);
    expect(formatReport(doctor)).toContain('Postgres 18; pg_search 0.27.0');
  });

  test('warns, and still passes, when a project has no checks', async () => {
    const file = ProjectFile.parse({
      project: { name: 'web' },
      repositories: [{ url: 'https://example.com/octo/example' }],
    });
    const unchecked = { ...workspace, projects: [{ folder: '/w/projects/web', file }] };
    const environment = {
      EDGAR_DATABASE_URL: 'postgres://edgar:edgar@127.0.0.1:1/edgar',
      EDGAR_APPLICATION_DATABASE_URL: 'postgres://edgar_application:app@127.0.0.1:1/edgar',
    };
    const doctor = await runDoctor('/nowhere', environment, noHost, {
      loadWorkspace: () => Promise.resolve(ok(unchecked)),
      loadConfiguration,
      inspect,
    });
    expect(doctor.ok).toBe(true);
    expect(doctor.checks.find((check) => check.name === 'projects')).toMatchObject({
      status: 'warn',
      code: 'error_project_checks_missing',
    });
  });

  test('checks the runtimes and the model prices of the agents against the mounted extensions', async () => {
    const doctor = await runDoctor('/nowhere', {}, noHost, {
      loadWorkspace,
      loadConfiguration,
      loadRegistry: () => Promise.resolve(ok({ agents: [], skills: [] })),
      inspect,
    });
    expect(doctor.checks.find((check) => check.name === 'agent runtimes')).toMatchObject({
      status: 'pass',
      detail: 'none',
    });
    expect(doctor.checks.find((check) => check.name === 'model prices')).toMatchObject({
      detail: 'no agent on a mounted runtime names a model',
    });
  });

  test('fails with a fix when the database URL is unset', async () => {
    const doctor = await runDoctor('/nowhere', {}, noHost, {
      loadWorkspace,
      loadConfiguration,
      inspect,
    });
    expect(doctor.checks.find((check) => check.name === 'database')).toMatchObject({
      status: 'fail',
    });
  });

  test('fails on a malformed database URL without trying to connect', async () => {
    const environment = { EDGAR_DATABASE_URL: 'postgres://[bad' };
    const refuse = () => Promise.reject(new Error('must not connect'));
    const doctor = await runDoctor('/nowhere', environment, noHost, {
      loadWorkspace,
      loadConfiguration,
      inspect: refuse,
    });
    expect(doctor.checks.find((check) => check.name === 'database')).toMatchObject({
      status: 'fail',
    });
  });

  test('skips the database when the workspace is broken', async () => {
    const broken = () =>
      Promise.resolve(
        err([
          {
            code: 'error_workspace_missing' as const,
            kind: 'not_found' as const,
            message: 'No edgar.toml',
            fix: 'Run edgar init',
          },
        ]),
      );
    const doctor = await runDoctor('/nowhere', {}, noHost, {
      loadWorkspace: broken,
      loadConfiguration,
      inspect,
    });
    const [first, ...rest] = doctor.checks.map((check) => check.status);
    expect({ first, rest: [...new Set(rest)] }).toEqual({ first: 'fail', rest: ['skip'] });
    expect(doctor.checks.filter((check) => check.name === 'database')).toHaveLength(1);
  });
});
