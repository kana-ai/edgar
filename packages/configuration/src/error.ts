import type { ErrorCatalog } from '@edgar/core';

/** Every failure the configuration package returns, by code. */
export const errors = {
  error_toml_unreadable: {
    kind: 'invalid',
    description: '#{file}: #{reason}',
    fix: 'Fix the TOML syntax of #{file}.',
  },
  error_unknown_key: {
    kind: 'invalid',
    description: '#{file}: unknown key #{keys} in #{where}',
    fix: 'Remove it, or fix its spelling. Edgar refuses keys it does not know.',
  },
  error_invalid_value: {
    kind: 'invalid',
    description: '#{file}: #{where}: #{reason}',
    fix: 'Change #{where} in #{file}.',
  },
  error_workspace_missing: {
    kind: 'not_found',
    description: 'No edgar.toml in #{root}.',
    fix: 'Run `edgar init <folder>` to create a workspace, or point at the folder that has one.',
  },
  error_project_missing: {
    kind: 'not_found',
    description: 'edgar.toml lists project "#{name}", but #{file} does not exist.',
    fix: 'Create #{file}, or remove "#{name}" from workspace.projects.',
  },
  error_project_name_mismatch: {
    kind: 'invalid',
    description: '#{file} names itself "#{found}", but its folder is "#{name}".',
    fix: 'Make project.name match the folder name.',
  },
  error_configuration_unbuildable: {
    kind: 'invalid',
    description: 'edgar.config.ts does not build: #{reason}',
    fix: 'Fix the import or syntax it names.',
  },
  error_configuration_failed: {
    kind: 'invalid',
    description: 'edgar.config.ts failed while loading: #{reason}',
    fix: 'Fix the error it names.',
  },
  error_configuration_undefined: {
    kind: 'invalid',
    description: 'edgar.config.ts does not export a configuration.',
    fix: 'End it with: export default defineConfig({ extensions: [...] }).',
  },
  error_mount_plain: {
    kind: 'invalid',
    description: 'edgar.config.ts: extensions[#{index}] is not an extension.',
    fix: "Wrap it in the extension's function, for example linear({ teams: ['ENG'] }).",
  },
  error_mount_reserved: {
    kind: 'invalid',
    description: '#{where} uses a reserved name.',
    fix: "Mount it with another id: { id: '...' }.",
  },
  error_mount_id_invalid: {
    kind: 'invalid',
    description: '#{where} has an id that is not a lowercase slug.',
    fix: "Use lowercase letters, digits and dashes: { id: 'linear-two' }.",
  },
  error_project_extension_unknown: {
    kind: 'invalid',
    description:
      'Project #{project} has settings under [extensions.#{mount}], but no mounted extension with that id takes settings of a project.',
    fix: 'Remove [extensions.#{mount}] from projects/#{project}/edgar.toml, or mount that extension under the id #{mount} in edgar.config.ts.',
  },
  error_mount_duplicate: {
    kind: 'conflict',
    description: '#{where} is mounted twice.',
    fix: "Give the second one its own id, for example #{name}({...}, { id: '#{name}-2' }).",
  },
  error_variable_missing: {
    kind: 'invalid',
    description: '#{variable} is not set (needed by #{mount}).',
    fix: 'Set #{variable} in the workspace .env.',
  },
  error_variable_invalid: {
    kind: 'invalid',
    description: '#{variable} is set but not valid (needed by #{mount}).',
    fix: 'Change #{variable} in the workspace .env: #{reason}.',
  },
  error_variable_map_invalid: {
    kind: 'invalid',
    description: '#{mount}: its environment map is wrong: #{reason}.',
    fix: "Map only the extension's own variables, each to an upper snake case name, for example { environment: { GITHUB_TOKEN: 'OSS_GITHUB_TOKEN' } }.",
  },
  error_variables_incomplete: {
    kind: 'invalid',
    description: '#{mount}: #{reason}.',
    fix: 'Set it in the workspace .env.',
  },
  error_repository_forge_unknown: {
    kind: 'invalid',
    description:
      'Project #{project} names forge "#{forge}" for #{url}, but no mounted extension with that id is a forge.',
    fix: 'Set forge to the id of a forge mount in edgar.config.ts, such as github, or remove it when only one forge is mounted.',
  },
  error_repository_forge_unnamed: {
    kind: 'invalid',
    description:
      'Project #{project} names no forge for #{url}, and #{count} forges are mounted: #{forges}.',
    fix: 'Add forge = "<mount id>" to that [[repositories]] entry in projects/#{project}/edgar.toml.',
  },
  error_routing_project_unknown: {
    kind: 'invalid',
    description:
      'edgar.toml: routing.default_project is "#{project}", but workspace.projects does not list it.',
    fix: 'Add "#{project}" to workspace.projects, or set routing.default_project to a listed project.',
  },
  error_routing_alias_duplicate: {
    kind: 'conflict',
    description: '"#{alias}" names both project "#{first}" and project "#{second}".',
    fix: 'Remove "#{alias}" from routing.aliases in one of the two project files; a name routes to one project only.',
  },
  error_routing_missing: {
    kind: 'invalid',
    description:
      'Projects #{projects} all read the feeder mount "#{mount}", but edgar.toml has no [routing] section.',
    fix: 'Add [routing] to edgar.toml (default_project is optional) so each item of "#{mount}" starts one run in one project, or give each project its own mount.',
  },
} as const satisfies ErrorCatalog;
