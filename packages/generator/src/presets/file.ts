import { ProjectFile, ProjectName, Role, WorkspaceName, parseTomlFile } from '@edgar/configuration';
import { ok, skillName, type Problems, type Result } from '@edgar/core';
import { builtInExtensions, builtInNames, type BuiltInName } from '@edgar/extensions';
import { z } from 'zod';
import type { Preset } from './definition';

const PresetFile = z
  .strictObject({
    workspace: z.strictObject({
      name: WorkspaceName,
      extensions: z.array(z.enum(builtInNames)).min(1),
      default_role: Role.optional(),
    }),
    agents: z.strictObject({ skills: z.array(skillName).max(32) }).optional(),
    options: z.partialRecord(z.enum(builtInNames), z.record(z.string(), z.unknown())).default({}),
    projects: z
      .array(
        z.strictObject({
          name: ProjectName,
          repositories: z.array(z.url({ protocol: /^https$/, error: 'use an https URL' })).min(1),
          branch: ProjectFile.shape.repositories.element.shape.branch,
          ci: ProjectFile.shape.repositories.element.shape.ci,
          feeders: ProjectFile.shape.feeders,
          setup: ProjectFile.shape.setup,
          checks: ProjectFile.shape.checks,
        }),
      )
      .default([]),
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
 * Parses a preset file: a workspace name, the extensions to mount with their options, the projects with their repositories, and the skills every agent loads.
 * @param file The file's path, for messages.
 * @param text The file's TOML text.
 * @returns The preset, or every problem found.
 */
export function parsePresetFile(file: string, text: string): Result<Preset, Problems> {
  const parsed = parseTomlFile(file, text, PresetFile);
  if (!parsed.ok) return parsed;
  const { workspace, agents, options, projects } = parsed.value;
  return ok({
    workspace: workspace.name,
    ...(agents === undefined ? {} : { skills: agents.skills }),
    ...(workspace.default_role === undefined ? {} : { defaultRole: workspace.default_role }),
    projects: projects.map(({ name, repositories, branch, ci, feeders, setup, checks }) => ({
      name,
      repositories: repositories.map((url) => ({
        url,
        ...(branch === undefined ? {} : { branch }),
        ...(ci ? {} : { ci }),
      })),
      feeders,
      setup,
      checks,
    })),
    extensions: workspace.extensions.map((name) => ({
      extension: builtInExtensions[name],
      call: callOf(name, options[name]),
    })),
  });
}
