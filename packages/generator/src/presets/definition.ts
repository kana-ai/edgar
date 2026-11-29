import type { AccessSection, ProjectFile, WorkspaceFile } from '@edgar/configuration';
import type { BuiltInExtension } from '@edgar/extensions';

/** A repository a project works on; without a branch it uses the default branch, without ci it has CI, and its labels go on every pull request opened there. */
export interface PresetRepository {
  readonly url: string;
  readonly branch?: string;
  readonly ci?: boolean;
  readonly labels?: readonly string[];
}

/** A project `edgar init` writes, with the feeders, setup steps, checks, routing aliases, log investigations and releases its edgar.toml carries; none unless set. */
export interface PresetProject {
  readonly name: string;
  readonly repositories: readonly PresetRepository[];
  readonly feeders?: ProjectFile['feeders'];
  readonly setup?: ProjectFile['setup'];
  readonly checks?: ProjectFile['checks'];
  readonly routing?: ProjectFile['routing'];
  readonly investigate?: ProjectFile['investigate'];
  readonly releases?: NonNullable<ProjectFile['releases']>;
}

/** An extension `edgar init` mounts, and the call written into edgar.config.ts. */
export interface PresetExtension {
  readonly extension: BuiltInExtension;
  readonly call: string;
}

/** What `edgar init` writes: a workspace name, its projects, its extensions and, when set, its access rules, workers, run limits, routing and the skills every agent loads. */
export interface Preset {
  readonly workspace: string;
  readonly access?: AccessSection;
  readonly workers?: WorkspaceFile['workers'];
  readonly limits?: WorkspaceFile['limits'];
  readonly routing?: NonNullable<WorkspaceFile['routing']>;
  readonly skills?: readonly string[];
  readonly projects: readonly PresetProject[];
  readonly extensions: readonly PresetExtension[];
}
