import type { Project, Workspace } from '@edgar/configuration';
import { problem } from '@edgar/core';
import { errors } from '../error';
import { pass, warning, type Check } from '../report/check';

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
 * Checks that every project names the `[[checks]]` run before its pull requests open, and names the projects whose repositories have CI turned off.
 * @param workspace The workspace, when it loaded.
 * @returns No line without projects; else one warning per project with no checks, or one pass.
 */
export function checkProjects(workspace: Workspace | undefined): readonly Check[] {
  const projects = workspace?.projects ?? [];
  if (projects.length === 0) return [];
  const unchecked = projects.filter((project) => project.file.checks.length === 0);
  if (unchecked.length > 0) return unchecked.map(uncheckedWarning);
  const quiet = projects.filter(ciOff).map((project) => project.file.project.name);
  const off = quiet.length === 0 ? '' : `; CI off for ${quiet.join(', ')}`;
  return [pass('projects', `checks set for ${projects.length}${off}`)];
}
