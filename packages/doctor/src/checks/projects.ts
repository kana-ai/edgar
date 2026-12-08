import {
  forgeProblems,
  settingsProblems,
  type Project,
  type Workspace,
} from '@edgar/configuration';
import { problem, type ExtensionMount } from '@edgar/core';
import { errors } from '../error';
import { failures, pass, warning, type Check } from '../report/check';

/**
 * Tells whether any repository of a project has its CI turned off.
 * @param project The project.
 * @returns True when one repository sets ci = false.
 */
function ciOff(project: Project): boolean {
  return project.file.repositories.some((repository) => !repository.ci);
}

/**
 * Warns about one project with no checks: a project without CI either can never be marked ready.
 * @param project The project with no checks.
 * @returns The warning.
 */
function uncheckedWarning(project: Project): Check {
  const code = ciOff(project) ? 'error_project_unverifiable' : 'error_project_checks_missing';
  return warning('projects', problem(errors, code, { project: project.file.project.name }));
}

/**
 * Tells whether a project has checks and each one runs only when a change touches its paths, so most changes run none.
 * @param project The project.
 * @returns True when every check sets paths.
 */
function pathBound(project: Project): boolean {
  const { checks } = project.file;
  return checks.length > 0 && checks.every((check) => (check.paths ?? []).length > 0);
}

/** A check line that installs, or runs a tool that fetches its own dependencies. */
const installing = /\binstall\b|\bnpm ci\b|\buv sync\b|\bgo (?:build|test|vet|mod)\b|\bcargo\b/;

/**
 * Tells whether a project has checks but nothing that installs what they need: no setup step and no check line that installs.
 * shortcut: a check line is read by its words, so an install inside a script it calls is not seen; the warning's fix says to ignore it then.
 * @param project The project.
 * @returns True when nothing installs.
 */
function installsNothing(project: Project): boolean {
  const { checks, setup } = project.file;
  return checks.length > 0 && setup.length === 0 && !checks.some(({ run }) => installing.test(run));
}

/**
 * Warns about one project by its code.
 * @param code The catalog code, which names the project.
 * @returns The warning for a project.
 */
function projectWarning(
  code: 'error_project_checks_path_bound' | 'error_project_installs_nothing',
): (project: Project) => Check {
  return (project) =>
    warning('projects', problem(errors, code, { project: project.file.project.name }));
}

/**
 * Checks that every project names the `[[checks]]` run before its pull requests open, with one that runs on every change and something that installs what they need, and names the projects whose repositories have CI turned off.
 * shortcut: a project whose every check sets paths is only a warning, since a doctor error fails a live deploy; make it an error for a repository with CI off once live workspaces are clean.
 * @param workspace The workspace, when it loaded.
 * @returns No line without projects; else one warning per project with no checks, no check that always runs or nothing that installs, or one pass.
 */
export function checkProjects(workspace: Workspace | undefined): readonly Check[] {
  const projects = workspace?.projects ?? [];
  if (projects.length === 0) return [];
  const found = [
    ...projects.filter((project) => project.file.checks.length === 0).map(uncheckedWarning),
    ...projects.filter(pathBound).map(projectWarning('error_project_checks_path_bound')),
    ...projects.filter(installsNothing).map(projectWarning('error_project_installs_nothing')),
  ];
  if (found.length > 0) return found;
  const quiet = projects.filter(ciOff).map((project) => project.file.project.name);
  const off = quiet.length === 0 ? '' : `; CI off for ${quiet.join(', ')}`;
  return [pass('projects', `checks set for ${projects.length}${off}`)];
}

/**
 * Tells whether a project runs a dev stack for its runs, so the host needs the stack helper.
 * @param workspace The workspace, when it loaded.
 * @returns Whether a project sets `[stack]`.
 */
export function stacked(workspace: Workspace | undefined): boolean {
  return (workspace?.projects ?? []).some((project) => project.file.stack !== undefined);
}

/**
 * Checks that each repository can be pushed through one forge: the mount it names, or the only forge mounted.
 * @param workspace The workspace, when it loaded.
 * @param forges The ids of the forge mounts, when the configuration loaded.
 * @returns One failure per repository whose forge cannot be picked, or no line.
 */
export function checkForges(
  workspace: Workspace | undefined,
  forges: readonly string[] | undefined,
): readonly Check[] {
  if (workspace === undefined || forges === undefined) return [];
  const problems = forgeProblems(workspace.projects, forges);
  return problems.length === 0 ? [] : failures('projects', problems);
}

/**
 * Checks what each project sets for the mounted extensions under `[extensions.<mount>]`.
 * @param workspace The workspace, when it loaded.
 * @param mounts The mounted extensions, when the configuration loaded.
 * @returns One failure per table no mount takes and per setting that is not right, or no line.
 */
export function checkSettings(
  workspace: Workspace | undefined,
  mounts: readonly ExtensionMount[] | undefined,
): readonly Check[] {
  if (workspace === undefined || mounts === undefined) return [];
  const problems = settingsProblems(workspace.projects, mounts);
  return problems.length === 0 ? [] : failures('projects', problems);
}
