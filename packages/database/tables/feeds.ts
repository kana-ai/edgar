import type { Generated } from 'kysely';
import type { Json } from './json';

/** The feed states. */
export const feedStatuses = ['active', 'paused'] as const;

/** Whether a feed item's author is on the team, decided once at intake. */
export const feedTrusts = ['team', 'outside'] as const;

/** The states a stored version of a feed item can be in. */
export const feedItemStates = ['open', 'closed', 'merged'] as const;

/** The `feeds` table: one row per feeder of a project, archived when it leaves the configuration, with who paused it, when and why while it is paused. */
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
  readonly paused_by: string | null;
  readonly paused_at: Date | null;
  readonly pause_reason: string | null;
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

/** The `feed_items` table: each version of an upstream item stored once, with its untrusted text, its state and whether it was assigned to Edgar; versions stored before migration 0031 keep no state or assignment, and a sighting of a problem, such as a log incident, keeps its fingerprint, how many times it was seen and when first and last, from migration 0053, and from migration 0071 the email of the person it was assigned to, when the tracker names one. */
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
  readonly state: (typeof feedItemStates)[number] | null;
  readonly assigned_to_edgar: boolean | null;
  readonly assignee_email: string | null;
  readonly fingerprint: string | null;
  readonly seen_count: number | null;
  readonly first_seen_at: Date | null;
  readonly last_seen_at: Date | null;
}

/** The `decisions` table: a person's delivered word that closed a finding upstream, per mount and stable key. */
export interface DecisionsTable {
  readonly extension: string;
  readonly finding: string;
  readonly note: string;
  readonly reason: string;
  readonly decided_at: Date;
  readonly run_id: string | null;
  readonly updated_at: Generated<Date>;
}

/** The `card_requests` table: an Admin's ask for a run of one card of a feed, by its id or link, and the run it started or found, or why none started. */
export interface CardRequestsTable {
  readonly id: Generated<string>;
  readonly feed_id: string;
  readonly reference: string;
  readonly requested_by: string | null;
  readonly requested_at: Generated<Date>;
  readonly due_at: Generated<Date>;
  readonly run_id: string | null;
  readonly started: boolean | null;
  readonly failure: Json | null;
  readonly settled_at: Date | null;
}

/** The tables of migration 0008, with decisions from 0025, card requests from 0030 and the item states of 0031. */
export interface FeedTables {
  readonly feeds: FeedsTable;
  readonly cursors: CursorsTable;
  readonly feed_items: FeedItemsTable;
  readonly decisions: DecisionsTable;
  readonly card_requests: CardRequestsTable;
}
