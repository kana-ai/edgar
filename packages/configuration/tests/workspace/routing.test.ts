import { describe, expect, test } from 'bun:test';
import { ProjectFile, WorkspaceFile } from '../../src/schema/files';
import { routesOf, routingProblems } from '../../src/workspace/routing';
import { parseTomlFile } from '../../src/workspace/toml';

/**
 * Parses a project file that reads the given mounts.
 * @param name The project's name.
 * @param mounts The feeder mounts it reads.
 * @param aliases Its routing aliases, if any.
 * @param more More `[[repositories]]` entries, as TOML.
 * @returns The project as routing reads it.
 */
function project(
  name: string,
  mounts: readonly string[],
  aliases?: readonly string[],
  more: string = '',
) {
  const feeders = mounts
    .map((mount) => `[[feeders]]\nmount = "${mount}"\nworkflow = "card.to-pr"\n`)
    .join('');
  const routing = aliases === undefined ? '' : `[routing]\naliases = ${JSON.stringify(aliases)}\n`;
  const text = `[project]\nname = "${name}"\n[[repositories]]\nurl = "https://example.com/acme/${name}.git"\n${more}${feeders}${routing}`;
  const parsed = parseTomlFile(`projects/${name}/edgar.toml`, text, ProjectFile);
  if (!parsed.ok) throw new Error('the project file did not parse');
  return { file: parsed.value };
}

/**
 * Parses a root edgar.toml listing the projects, with an optional [routing] section.
 * @param projects The project names.
 * @param routing The [routing] section's text, or undefined for none.
 * @returns The parsed file.
 */
function workspace(projects: readonly string[], routing?: string) {
  const section = routing === undefined ? '' : `[routing]\n${routing}\n`;
  const text = `[workspace]\nname = "acme"\nprojects = ${JSON.stringify(projects)}\n${section}`;
  const parsed = parseTomlFile('edgar.toml', text, WorkspaceFile);
  if (!parsed.ok) throw new Error('the workspace file did not parse');
  return parsed.value;
}

describe('routingProblems', () => {
  test('accepts mounts read by one project each without [routing]', () => {
    const projects = [project('api', ['cards']), project('web', ['issues'])];
    expect(routingProblems(workspace(['api', 'web']), projects)).toEqual([]);
  });

  test('refuses a mount several projects read when edgar.toml has no [routing]', () => {
    const projects = [project('api', ['cards']), project('web', ['cards'])];
    expect(routingProblems(workspace(['api', 'web']), projects)).toMatchObject([
      { code: 'error_routing_missing' },
    ]);
    expect(routingProblems(workspace(['api', 'web'], ''), projects)).toEqual([]);
  });

  test('refuses a default project the workspace does not list', () => {
    const projects = [project('api', ['cards'])];
    expect(routingProblems(workspace(['api'], 'default_project = "docs"'), projects)).toMatchObject(
      [{ code: 'error_routing_project_unknown' }],
    );
  });

  test('refuses a name two projects answer to, case and svc: aside', () => {
    const projects = [
      project('api', ['cards'], ['backend']),
      project('web', ['cards'], ['SVC:Backend']),
    ];
    const clash = [project('api', ['cards']), project('web', ['cards'], ['api'])];
    expect(routingProblems(workspace(['api', 'web'], ''), projects)).toMatchObject([
      { code: 'error_routing_alias_duplicate' },
    ]);
    expect(routingProblems(workspace(['api', 'web'], ''), clash)).toMatchObject([
      { code: 'error_routing_alias_duplicate' },
    ]);
  });
});

describe('routesOf', () => {
  test('routes each shared mount by its projects in workspace order, their folded names and the default', () => {
    const projects = [
      project('api', ['cards', 'logs'], ['Backend', 'svc:server']),
      project('web', ['cards']),
    ];
    const routes = routesOf(workspace(['api', 'web'], 'default_project = "api"'), projects, []);
    expect([...routes]).toEqual([
      [
        'cards',
        {
          projects: [
            { name: 'api', names: ['api', 'backend', 'server'] },
            { name: 'web', names: ['web'] },
          ],
          defaultProject: 'api',
        },
      ],
    ]);
  });

  test('names every repository of each project with the forge it is pushed through and its branch, so a commit can be looked up', () => {
    const second =
      '[[repositories]]\nurl = "https://example.com/acme/api-jobs"\nbranch = "trunk"\n';
    const projects = [project('api', ['logs'], undefined, second), project('web', ['logs'])];
    const routes = routesOf(workspace(['api', 'web'], ''), projects, ['github']);
    expect(routes.get('logs')?.projects).toEqual([
      {
        name: 'api',
        names: ['api'],
        repositories: [
          { forge: 'github', name: 'acme/api', branch: 'main' },
          { forge: 'github', name: 'acme/api-jobs', branch: 'trunk' },
        ],
      },
      {
        name: 'web',
        names: ['web'],
        repositories: [{ forge: 'github', name: 'acme/web', branch: 'main' }],
      },
    ]);
  });

  test('names no repositories for a project when any of its repositories has no forge to ask or is not owner/name', () => {
    const projects = [project('api', ['logs']), project('web', ['logs'])];
    const unpicked = routesOf(workspace(['api', 'web'], ''), projects, ['github', 'gitlab']);
    expect(unpicked.get('logs')?.projects.map((entry) => entry.repositories)).toEqual([
      undefined,
      undefined,
    ]);
    const nested = '[[repositories]]\nurl = "https://example.com/acme/group/jobs"\n';
    const deep = [project('api', ['logs'], undefined, nested), project('web', ['logs'])];
    const routes = routesOf(workspace(['api', 'web'], ''), deep, ['github']);
    expect(routes.get('logs')?.projects.map((entry) => entry.repositories?.length)).toEqual([
      undefined,
      1,
    ]);
  });

  test('routes nothing when edgar.toml has no [routing]', () => {
    const projects = [project('api', ['cards']), project('web', ['cards'])];
    expect(routesOf(workspace(['api', 'web']), projects, []).size).toBe(0);
  });
});
