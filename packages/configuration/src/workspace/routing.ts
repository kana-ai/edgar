import { problem, type Problem, type RepositoryName } from '@edgar/core';
import { errors } from '../error';
import type { ProjectFile, WorkspaceFile } from '../schema/files';
import { repositoryForge } from './forges';

/** A repository routing may ask a forge about: the forge mount it is pushed through, its owner/name, and the branch EDGAR works on there. */
interface RoutedRepository {
  readonly forge: string;
  readonly name: RepositoryName;
  readonly branch: string;
}

/** How items of one feeder mount that several projects share go to one project: the projects in workspace order, each with its folded names and, when a forge can be picked for every one of them, its repositories, and the default project. */
export interface MountRouting {
  readonly projects: readonly {
    readonly name: string;
    readonly names: readonly string[];
    readonly repositories?: readonly RoutedRepository[];
  }[];
  readonly defaultProject?: string | undefined;
}

/** A project as routing reads it. */
interface Routed {
  readonly file: Pick<ProjectFile, 'project' | 'feeders' | 'routing'>;
}

/**
 * Folds a project name or alias the way labels are compared: trimmed, lower case, without a svc: prefix.
 * @param name The name.
 * @returns The folded name.
 */
function fold(name: string): string {
  const lowered = name.trim().toLowerCase();
  return lowered.startsWith('svc:') ? lowered.slice(4) : lowered;
}

/**
 * The names a project answers to: its own name, then its aliases, each folded once.
 * @param project The project.
 * @returns The names.
 */
function namesOf(project: Routed): readonly string[] {
  return [...new Set([project.file.project.name, ...project.file.routing.aliases].map(fold))];
}

/**
 * The feeder mounts more than one project reads, each with its projects in workspace order.
 * @param projects The workspace's projects.
 * @returns The shared mounts.
 */
function sharedMounts<P extends Routed>(projects: readonly P[]): ReadonlyMap<string, readonly P[]> {
  const readers = new Map<string, P[]>();
  for (const project of projects) {
    for (const mount of new Set(project.file.feeders.map((entry) => entry.mount)))
      readers.set(mount, [...(readers.get(mount) ?? []), project]);
  }
  return new Map([...readers].filter(([, found]) => found.length > 1));
}

/**
 * Finds the names two projects both answer to.
 * @param projects The workspace's projects.
 * @returns One problem per name claimed twice.
 */
function duplicateNames(projects: readonly Routed[]): readonly Problem[] {
  const owners = new Map<string, string>();
  const problems: Problem[] = [];
  for (const project of projects) {
    const name = project.file.project.name;
    for (const alias of namesOf(project)) {
      const first = owners.get(alias);
      if (first === undefined) owners.set(alias, name);
      else
        problems.push(
          problem(errors, 'error_routing_alias_duplicate', { alias, first, second: name }),
        );
    }
  }
  return problems;
}

/**
 * Checks routing across the workspace's files: the default project is listed, no name routes to two projects, and every feeder mount that several projects share has a [routing] section to share it by.
 * @param file The root edgar.toml, or only its [routing] section, as a preset holds it.
 * @param projects The workspace's projects.
 * @returns Every problem found.
 */
export function routingProblems(
  file: Pick<WorkspaceFile, 'routing'>,
  projects: readonly Routed[],
): readonly Problem[] {
  const listed = new Set(projects.map((project) => project.file.project.name));
  const fallback = file.routing?.default_project;
  const unknown =
    fallback === undefined || listed.has(fallback)
      ? []
      : [problem(errors, 'error_routing_project_unknown', { project: fallback })];
  const unrouted =
    file.routing === undefined
      ? [...sharedMounts(projects)].map(([mount, found]) =>
          problem(errors, 'error_routing_missing', {
            mount,
            projects: found.map((project) => project.file.project.name).join(', '),
          }),
        )
      : [];
  return [...unknown, ...duplicateNames(projects), ...unrouted];
}

/** A project as the routing of its mounts reads it, with its repositories. */
interface RoutedProject extends Routed {
  readonly file: Pick<ProjectFile, 'project' | 'feeders' | 'routing' | 'repositories'>;
}

/**
 * A repository as routing asks a forge about it: its forge mount, its owner/name and its branch, the default branch read as `main` as runs do.
 * @param project The project's name.
 * @param repository The repository entry.
 * @param forges The ids of the mounts that are forges.
 * @returns The repository, or undefined when no forge can be picked or its URL is not owner/name.
 */
function routedOf(
  project: string,
  repository: RoutedProject['file']['repositories'][number],
  forges: readonly string[],
): RoutedRepository | undefined {
  const forge = repositoryForge(project, repository, forges);
  const parts = new URL(repository.url).pathname
    .replace(/\.git$/, '')
    .split('/')
    .filter(Boolean);
  const [owner, name, ...rest] = parts;
  if (!forge.ok || forge.value === undefined || owner === undefined || name === undefined)
    return undefined;
  const branch = repository.branch ?? 'main';
  return rest.length > 0 ? undefined : { forge: forge.value, name: `${owner}/${name}`, branch };
}

/**
 * Every repository of a project, so routing can ask each one's forge whether it holds a commit; none when any one cannot be asked, since a commit there could not be found.
 * @param project The project.
 * @param forges The ids of the mounts that are forges.
 * @returns The repositories, or nothing.
 */
function repositoriesOf(
  project: RoutedProject,
  forges: readonly string[],
): Pick<MountRouting['projects'][number], 'repositories'> {
  const name = project.file.project.name;
  const routed = project.file.repositories.map((entry) => routedOf(name, entry, forges));
  const asked = routed.flatMap((entry) => (entry === undefined ? [] : [entry]));
  return asked.length === routed.length ? { repositories: asked } : {};
}

/**
 * Builds the routing of each feeder mount several projects share.
 * @param file The root edgar.toml.
 * @param projects The workspace's projects.
 * @param forges The ids of the mounts that are forges.
 * @returns The routing by mount id; a mount one project reads is left out, and so is every mount when edgar.toml has no [routing].
 */
export function routesOf(
  file: WorkspaceFile,
  projects: readonly RoutedProject[],
  forges: readonly string[],
): ReadonlyMap<string, MountRouting> {
  if (file.routing === undefined) return new Map();
  const defaultProject = file.routing.default_project;
  return new Map(
    [...sharedMounts(projects)].map(([mount, found]) => [
      mount,
      {
        projects: found.map((project) => ({
          name: project.file.project.name,
          names: namesOf(project),
          ...repositoriesOf(project, forges),
        })),
        ...(defaultProject === undefined ? {} : { defaultProject }),
      },
    ]),
  );
}
