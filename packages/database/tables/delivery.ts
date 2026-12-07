import type { Generated } from 'kysely';
import type { Json } from './json';

/** The outbox message states. */
export const outboxStatuses = ['pending', 'sending', 'delivered', 'skipped', 'dead'] as const;

/** The owed write states. */
export const owedWriteStatuses = ['owed', 'sending', 'settled', 'failed'] as const;

/** The `outbox` table: messages delivered once per lane, in order. */
export interface OutboxTable {
  readonly id: Generated<string>;
  readonly subscriber: string;
  readonly run_id: string | null;
  readonly dedupe_key: string;
  readonly payload: Json;
  readonly status: Generated<(typeof outboxStatuses)[number]>;
  readonly attempts: Generated<number>;
  readonly max_attempts: number;
  readonly ready_at: Generated<Date>;
  readonly lease_epoch: Generated<number>;
  readonly lease_token_hash: Buffer | null;
  readonly lease_expires_at: Date | null;
  readonly last_failure: Json | null;
  readonly created_at: Generated<Date>;
  readonly delivered_at: Date | null;
  readonly thread: string | null;
}

/** The `owed_writes` table: one slot of an outside object converging to its latest desired state. */
export interface OwedWritesTable {
  readonly id: Generated<string>;
  readonly extension: string;
  readonly target: string;
  readonly slot: string;
  readonly desired: Json;
  readonly version: Generated<number>;
  readonly delivered_version: Generated<number>;
  readonly run_id: string | null;
  readonly status: Generated<(typeof owedWriteStatuses)[number]>;
  readonly attempts: Generated<number>;
  readonly possibly_sent: Generated<boolean>;
  readonly ready_at: Generated<Date>;
  readonly lease_epoch: Generated<number>;
  readonly lease_token_hash: Buffer | null;
  readonly lease_expires_at: Date | null;
  readonly last_failure: Json | null;
  readonly updated_at: Generated<Date>;
  readonly parent_id: string | null;
}

/** The `incident_days` table: per tracker, log source, incident fingerprint and day, how often it was seen, how much a card or note told, whether a card was filed that day, and whether that day's note was written. */
export interface IncidentDaysTable {
  readonly tracker: string;
  readonly source: string;
  readonly fingerprint: string;
  readonly day: Date;
  readonly seen: Generated<number>;
  readonly reported: Generated<number>;
  readonly filed: Generated<boolean>;
  readonly noted: Generated<boolean>;
}

/** The `own_comments` table: the id a tracker gave each comment Edgar wrote, so feeds skip it on any mount. */
export interface OwnCommentsTable {
  readonly comment: string;
  readonly tracker: string;
  readonly written_at: Generated<Date>;
}

/** The `filed_cards` table: each card Edgar files on a tracker, by its id there, with the log source and incident it tracks, the short key the tracker gave it, and, from 0077, the newest title, body and version a feed read of it with the title and body first read after filing. */
export interface FiledCardsTable {
  readonly tracker: string;
  readonly card: string;
  readonly source: string | null;
  readonly fingerprint: string | null;
  readonly key: string | null;
  readonly filed_at: Generated<Date>;
  readonly title: string | null;
  readonly body: string | null;
  readonly upstream_version: string | null;
  readonly baseline_title: string | null;
  readonly baseline_body: string | null;
}

/** The tables of migration 0005, with owed_writes.parent_id from 0018, the incident days of 0069, the own comments of 0072 and the filed cards of 0073 with their text from 0077. */
export interface DeliveryTables {
  readonly outbox: OutboxTable;
  readonly owed_writes: OwedWritesTable;
  readonly incident_days: IncidentDaysTable;
  readonly own_comments: OwnCommentsTable;
  readonly filed_cards: FiledCardsTable;
}
