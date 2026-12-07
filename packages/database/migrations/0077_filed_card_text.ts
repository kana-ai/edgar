import { sql, type Kysely } from 'kysely';

/**
 * Adds what a feed last read of a card Edgar filed to filed_cards: its newest title, body and upstream version, and the title and body first read after filing as the baseline, so a person's edit to the card is known by its text differing from the baseline, and the card's next run takes that text. The card is never stored as a feed item, so it stays out of feeder lists and item views. The application role may update the new columns too; every column stays null for a card no feed read since.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE filed_cards
      ADD COLUMN title text NULL,
      ADD COLUMN body text NULL,
      ADD COLUMN upstream_version text NULL,
      ADD COLUMN baseline_title text NULL,
      ADD COLUMN baseline_body text NULL,
      ADD CONSTRAINT filed_cards_title_check
        CHECK (octet_length(title) <= 4096 AND octet_length(baseline_title) <= 4096),
      ADD CONSTRAINT filed_cards_body_check
        CHECK (octet_length(body) <= 65536 AND octet_length(baseline_body) <= 65536),
      ADD CONSTRAINT filed_cards_upstream_version_check
        CHECK (char_length(upstream_version) BETWEEN 1 AND 300);
    GRANT UPDATE (title, body, upstream_version, baseline_title, baseline_body)
      ON filed_cards TO edgar_application`.execute(database);
}

/**
 * Drops the card text columns; the text a feed read of filed cards is lost, and runs of a filed card start from their stored item again.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE filed_cards
      DROP COLUMN title,
      DROP COLUMN body,
      DROP COLUMN upstream_version,
      DROP COLUMN baseline_title,
      DROP COLUMN baseline_body`.execute(database);
}
