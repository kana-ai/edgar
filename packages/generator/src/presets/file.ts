import {
  AccessSection,
  LimitsSection,
  ProjectFile,
  ProjectName,
  Role,
  WorkspaceFile,
  WorkspaceName,
  parseTomlFile,
  routingProblems,
} from '@edgar/configuration';
import { err, ok, skillName, type Problems, type Result } from '@edgar/core';
import { builtInExtensions, builtInNames, type BuiltInName } from '@edgar/extensions';
import { z } from 'zod';
import type { Preset, PresetProject } from './definition';

const PresetFile = z
  .strictObject({
    workspace: z.strictObject({
      name: WorkspaceName,
      extensions: z.array(z.enum(builtInNames)).min(1),
      default_role: Role.optional(),
    }),
    access: AccessSection.optional(),
    workers: WorkspaceFile.shape.workers.unwrap().optional(),
    limits: LimitsSection.optional(),
    routing: WorkspaceFile.shape.routing,
    agents: z.strictObject({ skills: z.array(skillName).max(32) }).optional(),
    options: z.partialRecord(z.enum(builtInNames), z.record(z.string(), z.unknown())).default({}),
    projects: z
      .array(
        z.strictObject({
          name: ProjectName,
          repositories: z.array(z.url({ protocol: /^https$/, error: 'use an https URL' })).min(1),
          branch: ProjectFile.shape.repositories.element.shape.branch,
          ci: ProjectFile.shape.repositories.element.shape.ci,
          labels: ProjectFile.shape.repositories.element.shape.labels,
          feeders: ProjectFile.shape.feeders,
          setup: ProjectFile.shape.setup,
          checks: ProjectFile.shape.checks,
          routing: ProjectFile.shape.routing,
          investigate: ProjectFile.shape.investigate,
          releases: ProjectFile.shape.releases,
        }),
      )
      .default([]),
  })
  .refine((file) => file.workspace.default_role === undefined || file.access === undefined, {
    message: 'set the default role once: move workspace.default_role into [access]',
    path: ['workspace', 'default_role'],
  })
  .superRefine((file, context) => {
    for (const name of builtInNames) {
      const options = file.options[name];
      if (options === undefined) continue;
      if (!file.workspace.extensions.includes(name)) {
        context.addIssue({
          code: 'custom',
          path: ['options', name],
          message: `list "${name}" in workspace.extensions, or remove its options`,
        });
      }
      const parsed = builtInExtensions[name].definition.options.safeParse(options);
      for (const issue of parsed.error?.issues ?? []) {
        context.addIssue({
          code: 'custom',
          path: ['options', name, ...issue.path],
          message: issue.message,
        });
      }
    }
  });

type PresetFile = z.output<typeof PresetFile>;

/**
 * Writes the call that mounts an extension, with the preset's options as a literal.
 * @param name The extension.
 * @param options The options the preset gives it, if any.
 * @returns The call, such as `googleIap({"domains":["example.com"]})`.
 */
function callOf(name: BuiltInName, options: Readonly<Record<string, unknown>> | undefined): string {
  const argument = options === undefined ? '' : JSON.stringify(options);
  return `${builtInExtensions[name].exportName}(${argument})`;
}

/**
 * Reads the projects of a parsed preset file, carrying a project's branch, ci and labels to each of its repositories.
 * @param projects The parsed projects.
 * @returns The preset projects.
 */
function projectsOf(projects: PresetFile['projects']): readonly PresetProject[] {
  return projects.map(
    ({
      name,
      repositories,
      branch,
      ci,
      labels,
      feeders,
      setup,
      checks,
      routing,
      investigate,
      releases,
    }) => ({
      name,
      repositories: repositories.map((url) => ({
        url,
        ...(branch === undefined ? {} : { branch }),
        ...(ci ? {} : { ci }),
        ...(labels.length === 0 ? {} : { labels }),
      })),
      feeders,
      setup,
      checks,
      routing,
      investigate,
      ...(releases === undefined ? {} : { releases }),
    }),
  );
}

/**
 * Reads the access rules of a parsed preset file: its [access] section, or a workspace default role alone.
 * @param file The parsed preset file.
 * @returns The access rules, or undefined when the preset sets none.
 */
function accessOf(file: PresetFile): Preset['access'] {
  if (file.access !== undefined) return file.access;
  const role = file.workspace.default_role;
  return role === undefined ? undefined : { default_role: role, grants: [] };
}

/**
 * Parses a preset file: a workspace name, the extensions to mount with their options, the projects with their repositories and aliases, and the access rules, workers, run limits, routing and skills of the root edgar.toml; routing is checked across the projects as a hand-written workspace is.
 * @param file The file's path, for messages.
 * @param text The file's TOML text.
 * @returns The preset, or every problem found.
 */
export function parsePresetFile(file: string, text: string): Result<Preset, Problems> {
  const parsed = parseTomlFile(file, text, PresetFile);
  if (!parsed.ok) return parsed;
  const { workspace, agents, workers, limits, routing, options } = parsed.value;
  const projects = projectsOf(parsed.value.projects);
  const routed = routingProblems(
    { routing },
    parsed.value.projects.map(({ name, feeders, routing: aliases }) => ({
      file: { project: { name }, feeders, routing: aliases },
    })),
  );
  if (routed.length > 0) return err(routed);
  const access = accessOf(parsed.value);
  return ok({
    workspace: workspace.name,
    ...(agents === undefined ? {} : { skills: agents.skills }),
    ...(access === undefined ? {} : { access }),
    ...(workers === undefined ? {} : { workers }),
    ...(limits === undefined ? {} : { limits }),
    ...(routing === undefined ? {} : { routing }),
    projects,
    extensions: workspace.extensions.map((name) => ({
      extension: builtInExtensions[name],
      call: callOf(name, options[name]),
    })),
  });
}
