import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';
import type { ProjectFile } from '../schema/files';

/** A repository entry of a project file. */
type Repository = ProjectFile['repositories'][number];

/**
 * Picks the forge mount a repository is pushed through: the one it names, or the only forge mounted.
 * @param project The project's name.
 * @param repository The repository entry.
 * @param forges The ids of the mounts that are forges.
 * @returns The mount id, undefined when no forge is mounted and none is named, or why none can be picked.
 */
export function repositoryForge(
  project: string,
  repository: Repository,
  forges: readonly string[],
): Result<string | undefined, Problem> {
  const { url, forge } = repository;
  if (forge !== undefined)
    return forges.includes(forge)
      ? ok(forge)
      : err(problem(errors, 'error_repository_forge_unknown', { project, forge, url }));
  if (forges.length <= 1) return ok(forges[0]);
  const named = forges.join(', ');
  return err(
    problem(errors, 'error_repository_forge_unnamed', {
      project,
      url,
      count: forges.length,
      forges: named,
    }),
  );
}

/**
 * Finds every repository whose forge cannot be picked, so a workspace that mounts two forges names one for each repository before any run starts.
 * @param projects The workspace's projects.
 * @param forges The ids of the mounts that are forges.
 * @returns One problem per such repository.
 */
export function forgeProblems(
  projects: readonly { readonly file: Pick<ProjectFile, 'project' | 'repositories'> }[],
  forges: readonly string[],
): readonly Problem[] {
  return projects.flatMap((project) =>
    project.file.repositories.flatMap((repository) => {
      const picked = repositoryForge(project.file.project.name, repository, forges);
      return picked.ok ? [] : [picked.error];
    }),
  );
}
