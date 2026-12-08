import {
  AccessSection,
  LimitsSection,
  MountId,
  ProjectFile,
  ProjectName,
  Role,
  VariableName,
  WorkspaceFile,
  WorkspaceName,
  parseTomlFile,
  routingProblems,
} from '@edgar/configuration';
import {
  err,
  ok,
  skillName,
  variableMapReasons,
  type Problems,
  type Result,
  type VariableMap,
} from '@edgar/core';
import { builtInExtensions, builtInNames, type BuiltInName } from '@edgar/extensions';
import { z } from 'zod';
import type { Preset, PresetExtension, PresetProject } from './definition';

const segment = '[A-Za-z0-9_-][A-Za-z0-9._-]*';

const WorkspacePath = z
  .string()
  .max(256)
  .regex(
    new RegExp(`^\\./(${segment}/)*${segment}\\.(ts|js)$`),
    'use a ./ path to a .ts or .js file inside the workspace, such as ./extensions/sym/index.ts, with no . or .. segment',
  );

const PresetMount = z
  .strictObject({
    id: MountId,
    extension: z.enum(builtInNames).optional(),
    from: WorkspacePath.optional(),
    export: z
      .string()
      .regex(/^[A-Za-z_$][A-Za-z0-9_$]*$/, 'use the name the module exports, such as sym')
      .optional(),
    options: z.record(z.string(), z.unknown()).optional(),
    environment: z.record(VariableName, VariableName).default({}),
  })
  .refine((mount) => (mount.extension === undefined) !== (mount.from === undefined), {
    message: 'set either extension, a built-in name, or from, a file of the workspace',
    path: ['from'],
  })
  .refine((mount) => (mount.from === undefined) === (mount.export === undefined), {
    message: 'set export together with from, and only with from',
    path: ['export'],
  });

type PresetMount = z.output<typeof PresetMount>;

/**
 * Adds an issue for each option a built-in extension's schema refuses.
 * @param name The extension.
 * @param options The options the preset gives it.
 * @param path Where the options are in the preset.
 * @param context The refinement context.
 * @returns Nothing; issues are added to the context.
 */
function optionIssues(
  name: BuiltInName,
  options: unknown,
  path: readonly (string | number)[],
  context: z.RefinementCtx,
): void {
  const parsed = builtInExtensions[name].definition.options.safeParse(options);
  for (const issue of parsed.error?.issues ?? []) {
    context.addIssue({ code: 'custom', path: [...path, ...issue.path], message: issue.message });
  }
}

/**
 * Tells where an import name comes from, so two modules never give edgar.config.ts one name.
 * @param mount The mount.
 * @returns The import name and its module.
 */
function importOf(mount: PresetMount): readonly [name: string, from: string] {
  if (mount.extension === undefined) return [mount.export ?? '', mount.from ?? ''];
  const { exportName, importFrom } = builtInExtensions[mount.extension];
  return [exportName, importFrom];
}

/**
 * Adds an issue for each mount whose id is taken, whose import name another module gives, or whose options or variable map its built-in extension refuses.
 * @param workspace The preset's workspace section.
 * @param context The refinement context.
 * @returns Nothing; issues are added to the context.
 */
function mountIssues(
  workspace: {
    readonly extensions: readonly BuiltInName[];
    readonly mounts: readonly PresetMount[];
  },
  context: z.RefinementCtx,
): void {
  const ids = new Set<string>(workspace.extensions);
  const imports = new Map<string, string>([['defineConfig', '@edgar/core']]);
  for (const name of workspace.extensions) {
    imports.set(builtInExtensions[name].exportName, builtInExtensions[name].importFrom);
  }
  for (const [index, mount] of workspace.mounts.entries()) {
    const path = ['workspace', 'mounts', index];
    const add = (key: string, message: string) =>
      context.addIssue({ code: 'custom', path: [...path, key], message });
    if (ids.has(mount.id)) add('id', `mount id "${mount.id}" is taken; give each mount its own id`);
    ids.add(mount.id);
    const [name, from] = importOf(mount);
    const known = imports.get(name);
    if (known !== undefined && known !== from) {
      add('export', `${name} is already imported from ${known}; export it under another name`);
    }
    imports.set(name, from);
    if (mount.extension === undefined) continue;
    if (mount.options !== undefined) {
      optionIssues(mount.extension, mount.options, [...path, 'options'], context);
    }
    const definition = builtInExtensions[mount.extension].definition;
    for (const reason of variableMapReasons(definition, mount.environment)) {
      add('environment', reason);
    }
  }
}

const PresetFile = z
  .strictObject({
    workspace: z.strictObject({
      name: WorkspaceName,
      extensions: z.array(z.enum(builtInNames)).min(1),
      mounts: z.array(PresetMount).max(32).default([]),
      default_role: Role.optional(),
    }),
    access: AccessSection.optional(),
    workers: WorkspaceFile.shape.workers.unwrap().optional(),
    limits: LimitsSection.optional(),
    reminders: WorkspaceFile.shape.reminders,
    routing: WorkspaceFile.shape.routing,
    checks: WorkspaceFile.shape.checks,
    sandbox: WorkspaceFile.shape.sandbox.unwrap().optional(),
    agents: z.strictObject({ skills: z.array(skillName).max(32) }).optional(),
    workflows: WorkspaceFile.shape.workflows.unwrap().optional(),
    modes: WorkspaceFile.shape.modes.unwrap().optional(),
    options: z.partialRecord(z.enum(builtInNames), z.record(z.string(), z.unknown())).default({}),
    projects: z
      .array(
        z
          .strictObject({
            name: ProjectName,
            protected: ProjectFile.shape.project.shape.protected,
            never_edit: ProjectFile.shape.project.shape.never_edit,
            analyze: ProjectFile.shape.project.shape.analyze,
            allow_installs: ProjectFile.shape.project.shape.allow_installs,
            bug_labels: ProjectFile.shape.project.shape.bug_labels.unwrap().optional(),
            repositories: z.array(z.url({ protocol: /^https$/, error: 'use an https URL' })).min(1),
            branch: ProjectFile.shape.repositories.element.shape.branch,
            ci: ProjectFile.shape.repositories.element.shape.ci,
            labels: ProjectFile.shape.repositories.element.shape.labels,
            private: ProjectFile.shape.repositories.element.shape.private,
            sign_off: ProjectFile.shape.repositories.element.shape.sign_off,
            forge: ProjectFile.shape.repositories.element.shape.forge,
            feeders: ProjectFile.shape.feeders,
            setup: ProjectFile.shape.setup,
            checks: ProjectFile.shape.checks,
            notices: ProjectFile.shape.notices,
            routing: ProjectFile.shape.routing,
            investigate: ProjectFile.shape.investigate,
            releases: ProjectFile.shape.releases,
            stages: ProjectFile.shape.stages,
            approvals: ProjectFile.shape.approvals,
            slot_environment: ProjectFile.shape.slot_environment,
            stack: ProjectFile.shape.stack,
            workflows: ProjectFile.shape.workflows.unwrap().optional(),
            extensions: ProjectFile.shape.extensions,
          })
          .refine(
            (project) => project.stack === undefined || project.slot_environment === undefined,
            {
              message: 'give a project stack or slot_environment, not both',
              path: ['stack'],
            },
          ),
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
      optionIssues(name, options, ['options', name], context);
    }
    mountIssues(file.workspace, context);
  });

type PresetFile = z.output<typeof PresetFile>;

/**
 * Writes the call that mounts an extension, with the preset's options and the mount's id and variable map as JSON literals.
 * @param exportName The name the extension is imported as.
 * @param options The options the preset gives it, if any.
 * @param mount The mount's id and variable map, when it is not mounted under its own name.
 * @returns The call, such as `googleIap({"domains":["example.com"]})`.
 */
function callOf(
  exportName: string,
  options: Readonly<Record<string, unknown>> | undefined,
  mount?: { readonly id: string; readonly environment: VariableMap },
): string {
  const given = options === undefined ? undefined : JSON.stringify(options);
  if (mount === undefined) return `${exportName}(${given ?? ''})`;
  const { id, environment } = mount;
  const placement = Object.keys(environment).length === 0 ? { id } : { id, environment };
  return `${exportName}(${given ?? 'undefined'}, ${JSON.stringify(placement)})`;
}

/**
 * Makes the entry of a built-in extension, mounted under its own name or, with a mount, under an id and a variable map.
 * @param name The extension.
 * @param options The options the preset gives it, if any.
 * @param mount The mount's id and variable map, if any.
 * @returns The entry `edgar init` writes.
 */
export function builtInEntry(
  name: BuiltInName,
  options?: Readonly<Record<string, unknown>>,
  mount?: { readonly id: string; readonly environment: VariableMap },
): PresetExtension {
  const { exportName, importFrom, definition } = builtInExtensions[name];
  const map = mount?.environment ?? {};
  return {
    id: mount?.id ?? name,
    importFrom,
    exportName,
    call: callOf(exportName, options, mount),
    variables: Object.keys(definition.environment.shape).map(
      (variable) => map[variable] ?? variable,
    ),
    source: 'built-in',
  };
}

/**
 * Makes the entry of one `[[workspace.mounts]]` entry: a built-in extension again, or an extension of the workspace's own.
 * @param mount The parsed mount.
 * @returns The entry `edgar init` writes; a workspace extension lists only the variables its map renames.
 */
function mountEntry(mount: PresetMount): PresetExtension {
  if (mount.extension !== undefined) return builtInEntry(mount.extension, mount.options, mount);
  const [exportName, importFrom] = importOf(mount);
  return {
    id: mount.id,
    importFrom,
    exportName,
    call: callOf(exportName, mount.options, mount),
    variables: Object.values(mount.environment),
    source: 'workspace',
  };
}

/**
 * Reads the projects of a parsed preset file, carrying a project's branch, ci, labels, private, sign_off and forge to each of its repositories, and its feeders, setup steps, checks, routing and investigations as they are.
 * @param projects The parsed projects.
 * @returns The preset projects.
 */
function projectsOf(projects: PresetFile['projects']): readonly PresetProject[] {
  return projects.map(
    ({
      name,
      protected: globs,
      never_edit: barred,
      analyze,
      allow_installs,
      bug_labels,
      repositories,
      branch,
      ci,
      labels,
      private: linksCard,
      sign_off,
      forge,
      releases,
      stages,
      approvals,
      slot_environment,
      stack,
      workflows,
      extensions,
      ...lists
    }) => ({
      name,
      ...(globs.length === 0 ? {} : { protected: globs }),
      ...(barred.length === 0 ? {} : { never_edit: barred }),
      ...(analyze ? { analyze } : {}),
      ...(allow_installs ? { allow_installs } : {}),
      ...(bug_labels === undefined ? {} : { bug_labels }),
      repositories: repositories.map((url) => ({
        url,
        ...(branch === undefined ? {} : { branch }),
        ...(ci ? {} : { ci }),
        ...(labels.length === 0 ? {} : { labels }),
        ...(linksCard ? { private: true } : {}),
        ...(sign_off ? { sign_off: true } : {}),
        ...(forge === undefined ? {} : { forge }),
      })),
      ...lists,
      ...(releases === undefined ? {} : { releases }),
      ...(Object.keys(stages).length === 0 ? {} : { stages }),
      ...(approvals.add.length === 0 ? {} : { approvals }),
      ...(slot_environment === undefined ? {} : { slot_environment }),
      ...(stack === undefined ? {} : { stack }),
      ...(workflows === undefined ? {} : { workflows }),
      ...(Object.keys(extensions).length === 0 ? {} : { extensions }),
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
  return role === undefined ? undefined : { default_role: role, invitation_days: 7, grants: [] };
}

/**
 * Checks the routing of a parsed preset across its projects, as a hand-written workspace is checked.
 * @param preset The parsed preset file.
 * @returns Every routing problem.
 */
function presetRouting(preset: PresetFile): ReturnType<typeof routingProblems> {
  return routingProblems(
    { routing: preset.routing },
    preset.projects.map(({ name, feeders, routing: aliases }) => ({
      file: {
        project: {
          name,
          analyze: false,
          allow_installs: false,
          protected: [],
          never_edit: [],
          bug_labels: ['bug'],
        },
        feeders,
        routing: aliases,
      },
    })),
  );
}

/**
 * Parses a preset file: a workspace name, the extensions to mount with their options, the extra mounts with their ids and variable maps, the projects with their repositories and aliases, and the access rules, workers, run limits, reminders, routing, checks, skills, workflow knobs and run mode tools of the root edgar.toml; routing is checked across the projects as a hand-written workspace is.
 * @param file The file's path, for messages.
 * @param text The file's TOML text.
 * @returns The preset, or every problem found.
 */
export function parsePresetFile(file: string, text: string): Result<Preset, Problems> {
  const parsed = parseTomlFile(file, text, PresetFile);
  if (!parsed.ok) return parsed;
  const {
    workspace,
    agents,
    workers,
    limits,
    reminders,
    routing,
    checks,
    sandbox,
    workflows,
    modes,
    options,
  } = parsed.value;
  const projects = projectsOf(parsed.value.projects);
  const routed = presetRouting(parsed.value);
  if (routed.length > 0) return err(routed);
  const access = accessOf(parsed.value);
  return ok({
    workspace: workspace.name,
    ...(agents === undefined ? {} : { skills: agents.skills }),
    ...(access === undefined ? {} : { access }),
    ...(workers === undefined ? {} : { workers }),
    ...(limits === undefined ? {} : { limits }),
    ...(reminders === undefined ? {} : { reminders }),
    ...(routing === undefined ? {} : { routing }),
    ...(checks === undefined ? {} : { checks }),
    ...(sandbox === undefined ? {} : { sandbox }),
    ...(workflows === undefined ? {} : { workflows }),
    ...(modes === undefined ? {} : { modes }),
    projects,
    extensions: [
      ...workspace.extensions.map((name) => builtInEntry(name, options[name])),
      ...workspace.mounts.map(mountEntry),
    ],
  });
}
