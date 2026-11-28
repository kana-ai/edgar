import { err, ok, problem, type Problems, type Result } from '@edgar/core';
import { join } from 'node:path';
import { errors } from '../error';
import { ProjectFile, WorkspaceFile } from '../schema/files';
import type { ProjectName } from '../schema/names';
import { routingProblems } from './routing';
import { parseTomlFile } from './toml';

/** A project of a workspace: its folder and its parsed `edgar.toml`. */
export interface Project {
  readonly folder: string;
  readonly file: ProjectFile;
}

/** A workspace: its root folder, its parsed `edgar.toml` and its projects. */
export interface Workspace {
  readonly root: string;
  readonly file: WorkspaceFile;
  readonly projects: readonly Project[];
}

/**
 * Reads a file when it exists.
 * @param path The file's path.
 * @returns Its text, or undefined when there is no such file.
 */
async function readText(path: string): Promise<string | undefined> {
  const handle = Bun.file(path);
  return (await handle.exists()) ? handle.text() : undefined;
}

/**
 * Loads one project listed by the workspace.
 * @param root The workspace root.
 * @param name The project's name, which is also its folder.
 * @returns The project, or its problems.
 */
async function loadProject(root: string, name: ProjectName): Promise<Result<Project, Problems>> {
  const file = `projects/${name}/edgar.toml`;
  const text = await readText(join(root, file));
  if (text === undefined) return err([problem(errors, 'error_project_missing', { name, file })]);
  const project = parseTomlFile(file, text, ProjectFile);
  if (!project.ok) return project;
  if (project.value.project.name !== name) {
    return err([
      problem(errors, 'error_project_name_mismatch', {
        file,
        name,
        found: project.value.project.name,
      }),
    ]);
  }
  return ok({ folder: join(root, 'projects', name), file: project.value });
}

/**
 * Loads a workspace's root `edgar.toml` and every project it lists, then checks the routing across them.
 * @param root The workspace root.
 * @returns The workspace, or every problem found across its files.
 */
export async function loadWorkspace(root: string): Promise<Result<Workspace, Problems>> {
  const text = await readText(join(root, 'edgar.toml'));
  if (text === undefined) return err([problem(errors, 'error_workspace_missing', { root })]);
  const file = parseTomlFile('edgar.toml', text, WorkspaceFile);
  if (!file.ok) return file;
  const loaded = await Promise.all(
    file.value.workspace.projects.map((name) => loadProject(root, name)),
  );
  const problems = loaded.flatMap((result) => (result.ok ? [] : result.error));
  const projects = loaded.flatMap((result) => (result.ok ? [result.value] : []));
  if (problems.length > 0) return err(problems);
  const routing = routingProblems(file.value, projects);
  return routing.length > 0 ? err([...routing]) : ok({ root, file: file.value, projects });
}
