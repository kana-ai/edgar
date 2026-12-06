import { sql, type Kysely } from 'kysely';

/**
 * Adds own_comments: the id each tracker gave a comment Edgar wrote, kept by the tracker's extension, never its mount, before the send when the tracker lets Edgar choose the id and else when the write lands, so a feed of any mount of that extension, read with any key, skips Edgar's own comments by id, with no hidden marker in their text, while two extensions' ids never collide. It holds no run, so it outlives retention, and rows are only added.
 * shortcut: nothing deletes its rows, which is safe while each is one short row per comment Edgar writes; delete rows older than the oldest comment a feeder still reads if it ever grows large.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE own_comments (
      comment     text NOT NULL,
      tracker     text NOT NULL,
      written_at  timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT own_comments_pkey PRIMARY KEY (tracker, comment),
      CONSTRAINT own_comments_comment_check CHECK (char_length(comment) BETWEEN 1 AND 300),
      CONSTRAINT own_comments_tracker_check CHECK (char_length(tracker) BETWEEN 1 AND 100)
    );
    REVOKE UPDATE ON own_comments FROM edgar_application`.execute(database);
}

/**
 * Drops own_comments; feeds then know Edgar's comments only by author and marker, so a comment with no marker read through another mount's key counts as a person's.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE own_comments`.execute(database);
}
