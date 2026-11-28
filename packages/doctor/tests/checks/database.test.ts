import { WorkspaceFile, type Workspace } from '@edgar/configuration';
import { describe, expect, test } from 'bun:test';
import { checkApplicationDatabase, databaseURLs } from '../../src/checks/database';

const workspace: Workspace = {
  root: '/w',
  file: WorkspaceFile.parse({ workspace: { name: 'team' } }),
  projects: [],
};

const owner = 'postgres://edgar:secret@127.0.0.1:54329/edgar';
const application = 'postgres://edgar_application:other@127.0.0.1:54329/edgar';

describe('databaseURLs', () => {
  test('gives the owner URL to migrate with and the application URL for everything else', () => {
    expect(
      databaseURLs(workspace, {
        EDGAR_DATABASE_URL: owner,
        EDGAR_APPLICATION_DATABASE_URL: application,
      }),
    ).toMatchObject({ ok: true, value: { owner, application } });
  });

  test('refuses a missing application URL, so the server never falls back to the owner', () => {
    expect(databaseURLs(workspace, { EDGAR_DATABASE_URL: owner })).toMatchObject({
      ok: false,
      error: [{ code: 'error_database_application_url_unset' }],
    });
  });

  test('refuses an application URL that signs in as the owner', () => {
    const same = 'postgres://edgar:another@127.0.0.1:54329/edgar';
    expect(
      databaseURLs(workspace, { EDGAR_DATABASE_URL: owner, EDGAR_APPLICATION_DATABASE_URL: same }),
    ).toMatchObject({ ok: false, error: [{ code: 'error_database_application_url_owner' }] });
  });
});

describe('checkApplicationDatabase', () => {
  test('passes with an application role of its own and fails without one', () => {
    const both = { EDGAR_DATABASE_URL: owner, EDGAR_APPLICATION_DATABASE_URL: application };
    expect(checkApplicationDatabase(workspace, both)).toEqual([
      expect.objectContaining({ name: 'application database', status: 'pass' }),
    ]);
    expect(checkApplicationDatabase(workspace, { EDGAR_DATABASE_URL: owner })).toEqual([
      expect.objectContaining({ name: 'application database', status: 'fail' }),
    ]);
    expect(checkApplicationDatabase(undefined, {})).toEqual([
      expect.objectContaining({ name: 'application database', status: 'skip' }),
    ]);
  });
});
