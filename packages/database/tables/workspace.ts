import type { ReviewLevel } from '@edgar/core';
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

/** The `invitations` table: each invitation an Admin sent, pending until a sign-in with its email accepts it, an Admin revokes it, or it expires; null `invited_by` is the server's own command line. */
export interface InvitationsTable {
  readonly id: Generated<string>;
  readonly email: string;
  readonly role: 'viewer' | 'operator' | 'admin';
  readonly status: Generated<'pending' | 'accepted' | 'revoked'>;
  readonly invited_by: string | null;
  readonly created_at: Generated<Date>;
  readonly expires_at: Date;
  readonly answered_at: Date | null;
}

/** A member's role: none, or a role of `[access]`. */
export type MemberRole = 'none' | 'viewer' | 'operator' | 'admin';

/** The `members` table: every identity that signed in, with its workspace role once edgar.toml seeded it or an Admin set it. */
export interface MembersTable {
  readonly id: Generated<string>;
  readonly identity: string;
  readonly email: string;
  readonly display_name: string;
  readonly name: string | null;
  readonly chat_user: string | null;
  readonly chat_handle: string | null;
  readonly role: MemberRole | null;
  readonly created_at: Generated<Date>;
  readonly archived_at: Date | null;
  readonly last_seen_at: Date | null;
  readonly review_level: ReviewLevel | null;
}

/** The `audit_log` table: who did what to what, and when; the actor is null for the server's own command line. */
export interface AuditLogTable {
  readonly id: Generated<string>;
  readonly at: Generated<Date>;
  readonly actor: string | null;
  readonly action: string;
  readonly target: string;
  readonly detail: Generated<Json>;
}

/** The `member_grants` table: a member's role in one project, stored with their workspace role. */
export interface MemberGrantsTable {
  readonly member_id: string;
  readonly project: string;
  readonly role: MemberRole;
}

/** The `member_notifications` table: each event and channel a person turned on or off, overriding the default. */
export interface MemberNotificationsTable {
  readonly member_id: string;
  readonly event: string;
  readonly channel: string;
  readonly enabled: boolean;
  readonly updated_at: Generated<Date>;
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

/** The `pauses` table: each time an Admin paused new work, and who resumed it when, with no member for the server's own command line; at most one is open. The `allowed_*` columns are empty and unused since migration 0068, kept only for a rollback to the release before it, and dropped later. */
export interface PausesTable {
  readonly id: Generated<string>;
  readonly paused_by: string | null;
  readonly reason: string;
  readonly paused_at: Generated<Date>;
  readonly resumed_by: string | null;
  readonly resumed_at: Date | null;
  readonly allowed_project_id: string | null;
  readonly allowed_ticket: string | null;
}

/** The `pause_allowances` table: each card family a pause lets start, one card in its project. */
export interface PauseAllowancesTable {
  readonly pause_id: string;
  readonly project_id: string;
  readonly ticket: string;
  readonly created_at: Generated<Date>;
}

/** The `claim_holds` table: each time an Admin held claims, and who released them when, with no member for the server's own command line; at most one is open. */
export interface ClaimHoldsTable {
  readonly id: Generated<string>;
  readonly held_by: string | null;
  readonly reason: string | null;
  readonly held_at: Generated<Date>;
  readonly released_by: string | null;
  readonly released_at: Date | null;
}

/** The `extension_state` table: each mount's own values by key, with the version a write must name to replace one. */
export interface ExtensionStateTable {
  readonly mount_id: string;
  readonly key: string;
  readonly value: Json;
  readonly version: number;
  readonly updated_at: Generated<Date>;
}

/** The `schedules` table: when each mount's schedule runs next, its failed runs in a row and the code of the last failure. */
export interface SchedulesTable {
  readonly mount_id: string;
  readonly due_at: Generated<Date>;
  readonly failures: Generated<number>;
  readonly last_code: string | null;
  readonly updated_at: Generated<Date>;
}

/** The `shares` table: each text an extension published at a public link, by the SHA-256 of its random token, until the extension stops the link; null `created_by` is the local socket. */
export interface SharesTable {
  readonly token_hash: string;
  readonly mount_id: string;
  readonly title: string | null;
  readonly text: string;
  readonly created_by: string | null;
  readonly created_at: Generated<Date>;
  readonly revoked_at: Date | null;
}

/** The `access_tokens` table: each personal token a member made to reach `/mcp`, by the SHA-256 of its text, until they revoke it; `read` caps the member at Viewer. */
export interface AccessTokensTable {
  readonly id: Generated<string>;
  readonly member_id: string;
  readonly name: string;
  readonly hash: Buffer;
  readonly access: 'read' | 'write';
  readonly created_at: Generated<Date>;
  readonly last_used_at: Date | null;
  readonly revoked_at: Date | null;
  readonly client_id: string | null;
  readonly refresh_hash: Buffer | null;
  readonly expires_at: Date | null;
}

/** The `oauth_clients` table: each app that registered itself to connect to `/mcp` with OAuth, by its name and the addresses it may be sent back to. */
export interface OauthClientsTable {
  readonly id: Generated<string>;
  readonly name: string;
  readonly redirect_uris: string[];
  readonly created_at: Generated<Date>;
}

/** The `oauth_codes` table: each code a member allowed an app, by its SHA-256, until it is exchanged or expires. */
export interface OauthCodesTable {
  readonly hash: Buffer;
  readonly client_id: string;
  readonly member_id: string;
  readonly redirect_uri: string;
  readonly challenge: string;
  readonly access: 'read' | 'write';
  readonly expires_at: Date;
}

/** The tables of migration 0003, the pauses of 0026, the mounts' state of 0034, the claim holds of 0038, the schedules of 0041, the people's notification choices of 0046, the audit log of 0047, the member grants of 0048, the invitations of 0049, the shares of 0054, the access tokens of 0063, the allowed card of 0064, the allowed card families of 0068 and the OAuth apps and codes of 0074. */
export interface WorkspaceTables {
  readonly projects: ProjectsTable;
  readonly members: MembersTable;
  readonly member_grants: MemberGrantsTable;
  readonly invitations: InvitationsTable;
  readonly config_generations: ConfigGenerationsTable;
  readonly settings_changes: SettingsChangesTable;
  readonly pauses: PausesTable;
  readonly pause_allowances: PauseAllowancesTable;
  readonly extension_state: ExtensionStateTable;
  readonly claim_holds: ClaimHoldsTable;
  readonly schedules: SchedulesTable;
  readonly member_notifications: MemberNotificationsTable;
  readonly audit_log: AuditLogTable;
  readonly shares: SharesTable;
  readonly access_tokens: AccessTokensTable;
  readonly oauth_clients: OauthClientsTable;
  readonly oauth_codes: OauthCodesTable;
}
