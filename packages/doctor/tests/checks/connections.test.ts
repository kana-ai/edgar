import { WorkspaceFile, type Workspace } from '@edgar/configuration';
import { ok, problem } from '@edgar/core';
import { errors as databaseErrors } from '@edgar/database';
import { describe, expect, test } from 'bun:test';
import {
  checkConnections,
  connectionBudget,
  readLimits,
  workerPoolSize,
  type InspectConnections,
} from '../../src/checks/connections';

const workspace: Workspace = {
  root: '/w',
  file: WorkspaceFile.parse({ workspace: { name: 'team' } }),
  projects: [],
};

const environment = { EDGAR_DATABASE_URL: 'postgres://edgar:edgar@127.0.0.1:5432/edgar' };

/**
 * Answers the limits query with fixed limits.
 * @param max max_connections.
 * @param reserved The connections kept back.
 * @returns The inspector.
 */
function limits(max: number, reserved: number): InspectConnections {
  return () => Promise.resolve(ok({ max, reserved }));
}

describe('connectionBudget', () => {
  test('gives each worker a connection per slot and per background loop', () => {
    expect(workerPoolSize(1)).toBe(7);
    expect(workerPoolSize(4)).toBe(10);
  });

  test.each([
    [1, 1, 18],
    [8, 1, 74],
    [8, 4, 98],
    [64, 16, 1482],
  ])('budgets %i workers of %i slots at %i connections', (processes, slots, budget) => {
    expect(connectionBudget(processes, slots)).toBe(budget);
  });
});

describe('readLimits', () => {
  test('reads max_connections as text and the reserved sum as a number', async () => {
    const query = (): Promise<readonly unknown[]> => Promise.resolve([{ max: '100', reserved: 3 }]);
    expect(await readLimits(query)).toEqual({ ok: true, value: { max: 100, reserved: 3 } });
  });

  test.each([
    ['no row', []],
    ['a missing column', [{ max: '100' }]],
    ['a word for a count', [{ max: 'many', reserved: 3 }]],
    ['a negative count', [{ max: '100', reserved: -1 }]],
  ])('refuses %s with error_connection_limits_unreadable', async (_case, rows) => {
    const query = (): Promise<readonly unknown[]> => Promise.resolve(rows);
    expect(await readLimits(query)).toMatchObject({
      ok: false,
      error: [{ code: 'error_connection_limits_unreadable' }],
    });
  });
});

describe('checkConnections', () => {
  test('passes a budget within the connections ordinary roles may open', async () => {
    expect(await checkConnections(workspace, environment, 74, limits(100, 3))).toMatchObject([
      { name: 'connections', status: 'pass' },
    ]);
  });

  test('passes a budget equal to the connections ordinary roles may open', async () => {
    expect(await checkConnections(workspace, environment, 97, limits(100, 3))).toMatchObject([
      { status: 'pass' },
    ]);
  });

  test('fails a budget past max_connections minus the reserved ones', async () => {
    expect(await checkConnections(workspace, environment, 98, limits(100, 3))).toMatchObject([
      { name: 'connections', status: 'fail', code: 'error_connection_budget_exceeded' },
    ]);
  });

  test('fails with the database problem when the server cannot be read', async () => {
    const down: InspectConnections = () =>
      Promise.resolve({
        ok: false,
        error: [problem(databaseErrors, 'error_database_unreadable')],
      });
    expect(await checkConnections(workspace, environment, 10, down)).toMatchObject([
      { status: 'fail', code: 'error_database_unreadable' },
    ]);
  });

  test.each([
    ['the workspace did not load', undefined, environment],
    ['the database URL is not set', workspace, {}],
  ] as const)('skips while %s', async (_case, loaded, variables) => {
    expect(await checkConnections(loaded, variables, 10, limits(100, 3))).toMatchObject([
      { name: 'connections', status: 'skip' },
    ]);
  });
});
