import { sql, type Kysely } from 'kysely';

/**
 * Adds the day ledger of the incidents a log source files on a tracker: one row per incident fingerprint and day, with how often it was seen, how much of that a card or note already told, whether a card was filed for it that day, and whether that day's note was written. Filing reads it under one lock per tracker, source and day, so concurrent windows keep one card per fingerprint, the daily cap and one note a day.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE incident_days (
      tracker      text NOT NULL,
      source       text NOT NULL,
      fingerprint  text NOT NULL,
      day          date NOT NULL,
      seen         integer NOT NULL DEFAULT 0,
      reported     integer NOT NULL DEFAULT 0,
      filed        boolean NOT NULL DEFAULT false,
      noted        boolean NOT NULL DEFAULT false,
      CONSTRAINT incident_days_pkey PRIMARY KEY (tracker, source, fingerprint, day),
      CONSTRAINT incident_days_fingerprint_check CHECK (fingerprint ~ '^[0-9a-f]{16}$'),
      CONSTRAINT incident_days_counts_check CHECK (seen >= 0 AND reported >= 0)
    );
    CREATE INDEX incident_days_filed_index ON incident_days (tracker, source, day) WHERE filed`.execute(
    database,
  );
}

/**
 * Drops the day ledger, so filing counts nothing across windows again.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE incident_days`.execute(database);
}
