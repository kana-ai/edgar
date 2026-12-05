import { untrusted, type FeedComment, type RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import type { CommentFeed, CommentOptions } from './intake';
import { clean, clipBytes, nul } from './text';
import { commentIntake } from './trust';

/** A comment stored for the first time, cleaned and clipped, with its trust and its feed item; one kept while its run was busy and acted on later is marked late, so it never answers a question asked after it was written. */
export interface Kept {
  readonly comment: FeedComment;
  readonly trust: 'team' | 'outside';
  readonly item: string;
  readonly late?: true;
}

/**
 * Stores one comment once per comment id; Edgar's own comments and ones whose id cannot be stored are skipped.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param raw The comment as the feeder read it.
 * @param options The trust rules.
 * @returns The stored comment, or undefined when it was skipped or stored before.
 */
export async function keep(
  open: DatabaseTransaction,
  feed: CommentFeed,
  raw: FeedComment,
  options: CommentOptions,
): Promise<Kept | undefined> {
  const trust = commentIntake(raw, { ...options.access, project: feed.slug, kind: feed.kind });
  const id = Array.from(raw.commentId).length;
  if (trust === 'dropped' || id < 1 || id > 290 || raw.commentId.includes(nul)) return undefined;
  const comment = { ...raw, body: untrusted(clipBytes(clean(raw.body), 65_536)) };
  const inserted = await open
    .insertInto('feed_items')
    .values({
      feed_id: feed.feed_id,
      upstream_id: `comment:${comment.commentId}`,
      upstream_version: 'comment',
      author_id: clipBytes(clean(comment.author.id), 300) || 'unknown',
      trust,
      title: clipBytes(clean(`Comment on ${comment.on}`), 4096),
      body: comment.body,
    })
    .onConflict((conflict) =>
      conflict.columns(['feed_id', 'upstream_id', 'upstream_version']).doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
  return inserted === undefined ? undefined : { comment, trust, item: inserted.id };
}

/**
 * Links feed items to the run they started or signalled.
 * @param open The page's transaction.
 * @param items The feed items.
 * @param run The run.
 * @returns Nothing.
 */
export async function link(
  open: DatabaseTransaction,
  items: readonly string[],
  run: RunId,
): Promise<void> {
  await open.updateTable('feed_items').set({ run_id: run }).where('id', 'in', items).execute();
}
