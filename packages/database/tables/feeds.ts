import type { Generated } from 'kysely';
import type { Json } from './json';

/** The feed states. */
export const feedStatuses = ['active', 'paused'] as const;

/** Whether a feed item's author is on the team, decided once at intake. */
export const feedTrusts = ['team', 'outside'] as const;

/** The `feeds` table: one row per feeder of a project, archived when it leaves the configuration. */
export interface FeedsTable {
  readonly id: Generated<string>;
  readonly project_id: string;
  readonly extension: string;
  readonly name: string;
  readonly settings: Json;
  readonly status: Generated<(typeof feedStatuses)[number]>;
  readonly poll_seconds: number;
  readonly created_at: Generated<Date>;
  readonly archived_at: Date | null;
}

/** The `cursors` table: where each feed resumes, moved only by compare-and-swap on `version`. */
export interface CursorsTable {
  readonly feed_id: string;
  readonly position: string | null;
  readonly version: Generated<number>;
  readonly advanced_at: Generated<Date>;
  readonly due_at: Generated<Date>;
  readonly failures: Generated<number>;
  readonly last_failure: Json | null;
}

/** The `feed_items` table: each version of an upstream item stored once, with its untrusted text. */
export interface FeedItemsTable {
  readonly id: Generated<string>;
  readonly feed_id: string;
  readonly upstream_id: string;
  readonly upstream_version: string;
  readonly author_id: string;
  readonly trust: (typeof feedTrusts)[number];
  readonly title: string;
  readonly body: string;
  readonly run_id: string | null;
  readonly received_at: Generated<Date>;
}

/** The tables of migration 0008. */
export interface FeedTables {
  readonly feeds: FeedsTable;
  readonly cursors: CursorsTable;
  readonly feed_items: FeedItemsTable;
}
