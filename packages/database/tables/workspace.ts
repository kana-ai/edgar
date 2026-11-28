import type { Generated } from 'kysely';
import type { Json } from './json';

/** The `projects` table: one row per project folder of the workspace. */
export interface ProjectsTable {
  readonly id: Generated<string>;
  readonly slug: string;
  readonly name: string;
  readonly path: string;
  readonly config_digest: string;
  readonly created_at: Generated<Date>;
  readonly archived_at: Date | null;
}

/** The `members` table: every identity that signed in; roles live in the workspace file. */
export interface MembersTable {
  readonly id: Generated<string>;
  readonly identity: string;
  readonly email: string;
  readonly display_name: string;
  readonly created_at: Generated<Date>;
  readonly archived_at: Date | null;
}

/** The `config_generations` table: one row per configuration that loaded. */
export interface ConfigGenerationsTable {
  readonly id: Generated<string>;
  readonly hash: string;
  readonly files: Json;
  readonly extensions: Json;
  readonly loaded_at: Generated<Date>;
  readonly loaded_by: string;
}

/** The `settings_changes` table: the append-only record of each settings change. */
export interface SettingsChangesTable {
  readonly id: Generated<string>;
  readonly member_id: string;
  readonly file: string;
  readonly before_hash: string;
  readonly after_hash: string;
  readonly diff: string;
  readonly created_at: Generated<Date>;
}

/** The tables of migration 0003. */
export interface WorkspaceTables {
  readonly projects: ProjectsTable;
  readonly members: MembersTable;
  readonly config_generations: ConfigGenerationsTable;
  readonly settings_changes: SettingsChangesTable;
}
