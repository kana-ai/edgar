import { sql, type Kysely, type RawBuilder } from 'kysely';

/** The id a tracker that picks its cards' ids from their key, as Linear does, gives the card of a filing: `uuidOf('card:' || key)`, as `cardIdOf` in the core makes it. */
const cardId = sql`(
  SELECT substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-4' || substr(h, 14, 3) || '-'
    || substr('89ab', (position(substr(h, 17, 1) in '0123456789abcdef') - 1) % 4 + 1, 1)
    || substr(h, 18, 3) || '-' || substr(h, 21, 12)
  FROM (SELECT encode(sha256(convert_to('card:' || (f.request->>'key'), 'UTF8')), 'hex') AS h) hashed
)`;

/**
 * The last match of a marker in a filing's body, which Edgar writes after everything else, since a quoted log line can hold another.
 * @param pattern The marker, with its value as the one group.
 * @returns The SQL for the value, or null when the body holds none.
 */
function lastMarked(pattern: string): RawBuilder<string | null> {
  const body = sql`(f.request->>'body')`;
  return sql<
    string | null
  >`regexp_substr(${body}, ${pattern}, 1, greatest(regexp_count(${body}, ${pattern}), 1), '', 1)`;
}

/**
 * Adds filed_cards: each card Edgar files on a tracker, recorded when its filing is owed, with the log source and incident it tracks, and the short key the tracker gave it once filed. Feeds skip a recorded card by its id on any mount, windows read an open card's incident from it, and the failures of runs on Edgar's own fault tickets are known by it, with no hidden marker in the card's text. It holds no run, so it outlives retention; only the key is ever updated. The cards whose filing is still on record are recorded now, with their markers' source and incident and the key their run kept; a filing whose text holds an escaped NUL, which jsonb cannot hold, is left out, and its card stays known by its markers.
 * shortcut: nothing deletes its rows, since a card outlives its run and its record is what keeps it from waking a run; delete rows for cards the tracker deleted if it ever grows large.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE filed_cards (
      tracker      text NOT NULL,
      card         text NOT NULL,
      source       text NULL,
      fingerprint  text NULL,
      key          text NULL,
      filed_at     timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT filed_cards_pkey PRIMARY KEY (tracker, card),
      CONSTRAINT filed_cards_fingerprint_check CHECK (fingerprint ~ '^[0-9a-f]{16}$')
    );
    CREATE INDEX filed_cards_card_index ON filed_cards (card);
    REVOKE UPDATE ON filed_cards FROM edgar_application;
    GRANT UPDATE (key) ON filed_cards TO edgar_application`.execute(database);
  await sql`
    INSERT INTO filed_cards (tracker, card, source, fingerprint, key)
    SELECT DISTINCT ON (f.extension, id.card) f.extension, id.card,
      ${lastMarked('<!-- edgar:source=([^ ]{1,200}) -->')},
      ${lastMarked('<!-- edgar:incident=([0-9a-f]{16}) -->')}, f.key
    FROM (
      SELECT w.extension, w.id,
        CASE WHEN (w.desired #>> '{}') IS JSON OBJECT AND strpos(w.desired #>> '{}', '\\u0000') = 0
          THEN (w.desired #>> '{}')::jsonb END AS request,
        r.settings #>> '{filed,key}' AS key
      FROM owed_writes w
      LEFT JOIN runs r ON r.id = w.run_id AND r.settings->>'card' = w.target
      WHERE w.slot = 'file' AND jsonb_typeof(w.desired) = 'string'
    ) f
    CROSS JOIN LATERAL (SELECT ${cardId} AS card) id
    WHERE f.request->>'key' IS NOT NULL
    ORDER BY f.extension, id.card, f.key IS NULL, f.id
    ON CONFLICT DO NOTHING`.execute(database);
}

/**
 * Drops filed_cards; feeds, windows and the own-fault reader then know Edgar's cards only by the markers in their text, so a card filed with none would wake a run of its own.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE filed_cards`.execute(database);
}
