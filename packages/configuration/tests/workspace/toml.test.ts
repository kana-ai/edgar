import { describe, expect, test } from 'bun:test';
import { parseTomlFile } from '../../src/workspace/toml';
import { ProjectFile, WorkspaceFile } from '../../src/schema/files';

describe('parseTomlFile', () => {
  test('reads a workspace and fills the defaults', () => {
    const result = parseTomlFile(
      'edgar.toml',
      '[workspace]\nname = "team"\nprojects = ["api"]\n',
      WorkspaceFile,
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        workspace: { projects: ['api'] },
        database: {
          url_variable: 'EDGAR_DATABASE_URL',
          application_url_variable: 'EDGAR_APPLICATION_DATABASE_URL',
        },
        server: { port: 4100 },
      },
    });
  });

  test('makes every signed-in person an admin when [access] names no default', () => {
    expect(
      parseTomlFile('edgar.toml', '[workspace]\nname = "team"\n', WorkspaceFile),
    ).toMatchObject({
      ok: true,
      value: { access: { default_role: 'none', invitation_days: 7, grants: [] } },
    });
  });

  test.each([
    ['a role it does not know', 'default_role = "owner"\n'],
    [
      'two grants for one place',
      '[[access.grants]]\nemail = "a@example.com"\nrole = "viewer"\n[[access.grants]]\nemail = "A@example.com"\nrole = "admin"\n',
    ],
    [
      'a grant to a bad project name',
      '[[access.grants]]\nemail = "a@example.com"\nrole = "viewer"\nproject = "Web App"\n',
    ],
  ])('refuses [access] with %s', (_case, access) => {
    const text = `[workspace]\nname = "team"\n[access]\n${access}`;
    expect(parseTomlFile('edgar.toml', text, WorkspaceFile)).toMatchObject({
      ok: false,
      error: [{ code: 'error_invalid_value' }],
    });
  });

  test('refuses an unknown key with a fix', () => {
    const result = parseTomlFile(
      'edgar.toml',
      '[workspace]\nname = "team"\nprojcts = []\n',
      WorkspaceFile,
    );
    expect(result).toMatchObject({ ok: false, error: [{ code: 'error_unknown_key' }] });
  });

  test('refuses a bad workspace name', () => {
    const result = parseTomlFile('edgar.toml', '[workspace]\nname = "Big Team"\n', WorkspaceFile);
    expect(result).toMatchObject({ ok: false, error: [{ code: 'error_invalid_value' }] });
  });

  test('reports broken TOML as a value, not a throw', () => {
    const result = parseTomlFile('edgar.toml', '[workspace\n', WorkspaceFile);
    expect(result).toMatchObject({ ok: false, error: [{ code: 'error_toml_unreadable' }] });
  });

  test('refuses a plain http repo', () => {
    const text = '[project]\nname = "qa"\n[[repositories]]\nurl = "http://example.com/qa"\n';
    const result = parseTomlFile('projects/qa/edgar.toml', text, ProjectFile);
    expect(result).toMatchObject({ ok: false, error: [{ code: 'error_invalid_value' }] });
  });
});
