import { ProjectFile, WorkspaceFile, type Project, type Workspace } from '@edgar/configuration';
import { describe, expect, test } from 'bun:test';
import { checkForges, checkProjects, checkSettings } from '../../src/checks/projects';

/**
 * Builds a loaded project.
 * @param name The project's name.
 * @param checks Its `[[checks]]`.
 * @param ci Whether its repository has CI.
 * @param setup Its `[[setup]]` steps; one install by default.
 * @returns The project.
 */
function projectWith(
  name: string,
  checks: readonly { name: string; run: string; paths?: string[] }[],
  ci = true,
  setup: readonly { name: string; run: string }[] = [{ name: 'install', run: 'bun install' }],
): Project {
  const file = ProjectFile.parse({
    project: { name },
    repositories: [{ url: 'https://example.com/octo/example', ci }],
    checks,
    setup,
  });
  return { folder: `/w/projects/${name}`, file };
}

/**
 * Builds a loaded workspace.
 * @param projects Its projects.
 * @returns The workspace.
 */
function workspaceWith(projects: readonly Project[]): Workspace {
  return { root: '/w', file: WorkspaceFile.parse({ workspace: { name: 'team' } }), projects };
}

const tested = projectWith('web', [{ name: 'unit-tests', run: 'bun test' }]);

describe('checkProjects', () => {
  test('warns, without failing, for a project with repositories and no checks', () => {
    expect(checkProjects(workspaceWith([tested, projectWith('api', [])]))).toEqual([
      expect.objectContaining({
        name: 'projects',
        status: 'warn',
        code: 'error_project_checks_missing',
      }),
    ]);
  });

  test('names the project that has no checks', () => {
    const [line] = checkProjects(workspaceWith([projectWith('api', [])]));
    expect(line?.detail).toContain('api');
    expect(line?.fix).toContain('projects/api/edgar.toml');
  });

  test('passes when every project has checks', () => {
    expect(checkProjects(workspaceWith([tested]))).toMatchObject([{ status: 'pass' }]);
  });

  test('says nothing without projects or without a workspace', () => {
    expect(checkProjects(workspaceWith([]))).toEqual([]);
    expect(checkProjects(undefined)).toEqual([]);
  });

  test('names the projects whose repositories have CI turned off', () => {
    const quiet = projectWith('jobs', [{ name: 'unit-tests', run: 'go test ./...' }], false);
    const [line] = checkProjects(workspaceWith([tested, quiet]));
    expect(line).toMatchObject({ status: 'pass' });
    expect(line?.detail).toContain('CI off for jobs');
  });

  test('warns that a project with no CI and no checks can never be marked ready', () => {
    expect(checkProjects(workspaceWith([projectWith('jobs', [], false)]))).toEqual([
      expect.objectContaining({ status: 'warn', code: 'error_project_unverifiable' }),
    ]);
  });
});

describe('checkForges', () => {
  test('fails for a repository that names no forge while two are mounted', () => {
    expect(checkForges(workspaceWith([tested]), ['github', 'github-public'])).toEqual([
      expect.objectContaining({
        name: 'projects',
        status: 'fail',
        code: 'error_repository_forge_unnamed',
      }),
    ]);
  });

  test('says nothing when each repository has its forge, or when the configuration did not load', () => {
    expect(checkForges(workspaceWith([tested]), ['github'])).toEqual([]);
    expect(checkForges(workspaceWith([tested]), undefined)).toEqual([]);
    expect(checkForges(undefined, ['github', 'gitlab'])).toEqual([]);
  });
});

describe('checkSettings', () => {
  const file = { ...tested.file, extensions: { shots: { enabled: true } } };
  const set = workspaceWith([{ ...tested, file }]);

  test('fails for settings no mounted extension takes', () => {
    expect(checkSettings(set, [])).toEqual([
      expect.objectContaining({
        name: 'projects',
        status: 'fail',
        code: 'error_project_extension_unknown',
      }),
    ]);
  });

  test('says nothing when no project sets any, or when the configuration did not load', () => {
    expect(checkSettings(workspaceWith([tested]), [])).toEqual([]);
    expect(checkSettings(set, undefined)).toEqual([]);
    expect(checkSettings(undefined, [])).toEqual([]);
  });

  test('warns for a project whose every check sets paths, so a change elsewhere is never proved', () => {
    const bound = projectWith('svc', [
      { name: 'schema', run: 'schema-check', paths: ['schema/**'] },
      { name: 'web', run: 'web-check', paths: ['web/**'] },
    ]);
    const lines = checkProjects(workspaceWith([tested, bound]));
    expect(lines).toMatchObject([{ status: 'warn', code: 'error_project_checks_path_bound' }]);
    expect(lines[0]?.detail).toContain('svc');
  });

  test('a project with one check that runs on every change beside path-bound ones passes', () => {
    const mixed = projectWith('svc', [
      { name: 'schema', run: 'schema-check', paths: ['schema/**'] },
      { name: 'unit-tests', run: 'bun test' },
    ]);
    expect(checkProjects(workspaceWith([mixed]))).toMatchObject([{ status: 'pass' }]);
  });

  test('warns for a project with no setup step and no check that installs', () => {
    const bare = projectWith('web', [{ name: 'unit-tests', run: 'yarn test' }], true, []);
    const lines = checkProjects(workspaceWith([bare]));
    expect(lines).toMatchObject([{ status: 'warn', code: 'error_project_installs_nothing' }]);
    expect(lines[0]?.detail).toContain('web');
  });

  test('a check that installs, or a tool that fetches its own dependencies, is enough without a setup step', () => {
    const installs = projectWith('web', [{ name: 'ci', run: 'npm ci && npm test' }], true, []);
    const fetches = projectWith('jobs', [{ name: 'unit', run: 'go test ./...' }], true, []);
    expect(checkProjects(workspaceWith([installs, fetches]))).toMatchObject([{ status: 'pass' }]);
  });
});
