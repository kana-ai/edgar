import type { ProjectFile, Role } from '@edgar/configuration';
import type { BuiltInExtension } from '@edgar/extensions';

/** A repository a project works on; without a branch it uses the default branch, and without ci it has CI. */
export interface PresetRepository {
  readonly url: string;
  readonly branch?: string;
  readonly ci?: boolean;
}

/** A project `edgar init` writes, with the feeders, setup steps and checks its edgar.toml carries; none unless set. */
export interface PresetProject {
  readonly name: string;
  readonly repositories: readonly PresetRepository[];
  readonly feeders?: ProjectFile['feeders'];
  readonly setup?: ProjectFile['setup'];
  readonly checks?: ProjectFile['checks'];
}

/** An extension `edgar init` mounts, and the call written into edgar.config.ts. */
export interface PresetExtension {
  readonly extension: BuiltInExtension;
  readonly call: string;
}

/** What `edgar init` writes: a workspace name, its projects, its extensions and, when set, the role of an email with no grant and the skills every agent loads. */
export interface Preset {
  readonly workspace: string;
  readonly defaultRole?: Role;
  readonly skills?: readonly string[];
  readonly projects: readonly PresetProject[];
  readonly extensions: readonly PresetExtension[];
}
