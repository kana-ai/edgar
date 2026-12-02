import { problem, type ExtensionMount, type Problem } from '@edgar/core';
import { errors } from '../error';
import type { ProjectFile } from '../schema/files';
import { issuesToProblems } from '../schema/issues';

/**
 * Checks what each project sets for the mounted extensions under `[extensions.<mount>]`: the mount is there, its extension takes settings, and the settings are ones it takes.
 * @param projects The workspace's projects.
 * @param mounts The mounted extensions.
 * @returns One problem per table no mount takes, and per setting that is not right.
 */
export function settingsProblems(
  projects: readonly { readonly file: Pick<ProjectFile, 'project' | 'extensions'> }[],
  mounts: readonly ExtensionMount[],
): readonly Problem[] {
  return projects.flatMap(({ file }) =>
    Object.entries(file.extensions).flatMap(([mountId, settings]) => {
      const project = file.project.name;
      const taken = mounts.find((mount) => mount.mountId === mountId)?.definition.project;
      if (taken === undefined)
        return [problem(errors, 'error_project_extension_unknown', { project, mount: mountId })];
      const parsed = taken.safeParse(settings);
      const where = `projects/${project}/edgar.toml: [extensions.${mountId}]`;
      return parsed.success ? [] : issuesToProblems(where, parsed.error);
    }),
  );
}
