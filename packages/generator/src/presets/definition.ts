import type { AccessSection, ProjectFile, WorkspaceFile } from '@edgar/configuration';

/** A repository a project works on; without a branch it uses the default branch, without ci it has CI, its labels go on every pull request opened there, private lets those pull requests link the card, sign_off signs each commit off, and forge names the mount it is pushed through when the workspace mounts two forges. */
export interface PresetRepository {
  readonly url: string;
  readonly branch?: string;
  readonly ci?: boolean;
  readonly labels?: readonly string[];
  readonly private?: boolean;
  readonly sign_off?: boolean;
  readonly forge?: string;
}

/** A project `edgar init` writes, with the protected and never_edit paths, analysis checkout, whether its sessions may install, bug labels, feeders, setup steps, checks, routing aliases, log investigations, releases, stage timeouts, added approvals, slot environment, dev stack and workflow knobs its edgar.toml carries; none unless set. */
export interface PresetProject {
  readonly name: string;
  readonly protected?: readonly string[];
  readonly never_edit?: readonly string[];
  readonly analyze?: boolean;
  readonly allow_installs?: boolean;
  readonly bug_labels?: readonly string[];
  readonly repositories: readonly PresetRepository[];
  readonly feeders?: ProjectFile['feeders'];
  readonly setup?: ProjectFile['setup'];
  readonly checks?: ProjectFile['checks'];
  readonly notices?: ProjectFile['notices'];
  readonly routing?: ProjectFile['routing'];
  readonly investigate?: ProjectFile['investigate'];
  readonly releases?: NonNullable<ProjectFile['releases']>;
  readonly stages?: ProjectFile['stages'];
  readonly approvals?: ProjectFile['approvals'];
  readonly slot_environment?: NonNullable<ProjectFile['slot_environment']>;
  readonly stack?: NonNullable<ProjectFile['stack']>;
  readonly workflows?: ProjectFile['workflows'];
  readonly extensions?: ProjectFile['extensions'];
}

/** An extension `edgar init` mounts: its mount id, the import and call written into edgar.config.ts, and the variables it reads after its map; a workspace's own extension lists only the variables its map renames. */
export interface PresetExtension {
  readonly id: string;
  readonly importFrom: string;
  readonly exportName: string;
  readonly call: string;
  readonly variables: readonly string[];
  readonly source: 'built-in' | 'workspace';
}

/** What `edgar init` writes: a workspace name, its projects, its extensions and, when set, its access rules, workers, run limits, reminders, routing, the workspace scripts folder of its checks, the registries its sessions reach, the skills every agent loads, its workflow knobs and the tools of its run modes. */
export interface Preset {
  readonly workspace: string;
  readonly access?: AccessSection;
  readonly workers?: WorkspaceFile['workers'];
  readonly limits?: WorkspaceFile['limits'];
  readonly reminders?: NonNullable<WorkspaceFile['reminders']>;
  readonly routing?: NonNullable<WorkspaceFile['routing']>;
  readonly checks?: NonNullable<WorkspaceFile['checks']>;
  readonly sandbox?: WorkspaceFile['sandbox'];
  readonly skills?: readonly string[];
  readonly workflows?: WorkspaceFile['workflows'];
  readonly modes?: WorkspaceFile['modes'];
  readonly projects: readonly PresetProject[];
  readonly extensions: readonly PresetExtension[];
}
