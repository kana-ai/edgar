import { ok, type FeedItem, type Result, type Trust } from '@edgar/core';
import {
  parseRow,
  type CorruptRow,
  type DatabaseTransaction,
  type JsonValue,
} from '@edgar/database';
import { z } from 'zod';
import { feedProject } from './moves';
import { feedSettings } from './sync';
import { rulesOf, trustOf, type TrustRules } from './trust';
import type { PollOptions } from './types';

/** A run's settings as a retry reads them: the feed whose rules decided its trust, the project that owns that feed when the run was moved to one that reads no feed of its mount, the mode that trust gave it, and what it kept of its item. */
const retriedSettings = z.object({
  feed: z.string().min(1),
  feed_project: feedProject,
  mode: z.enum(['feeder_team', 'feeder_outside']),
  intake: z
    .object({
      author: z.object({ id: z.string(), email: z.string().optional() }),
      assigned: z.literal(true).optional(),
    })
    .optional(),
});

/** The author id the input of an item's run carries, all a run stored before runs kept their item's author has. */
const inputAuthor = z.object({ item: z.object({ authorId: z.string() }) });

/** A JSON object, whose other keys stay as they are when a retry sets one. */
const jsonObject = z.record(z.string(), z.json());

/** The feed whose rules decide a retry's trust, with its project's slug. */
const feedRow = z.object({
  id: z.string(),
  extension: z.string(),
  settings: feedSettings,
  slug: z.string(),
});

/** The workspace as a retry reads it now: the grants and Edgar's own accounts, and the extension each mount comes from, such as github. */
export interface LiveAccess {
  readonly access: PollOptions['access'];
  readonly kinds: ReadonlyMap<string, string>;
}

/** What a retry starts with once its trust is decided again: its settings and input, and whether the trust changed. */
export interface Retrusted {
  readonly settings: JsonValue;
  readonly input: JsonValue;
  readonly changed: boolean;
}

/** The item a retry decides from, and whether the run was stored before runs kept their item's author, when only the author's id is known. */
interface KeptItem {
  readonly item: Pick<FeedItem, 'author' | 'assignedToEdgar'>;
  readonly before: boolean;
}

/**
 * Reads the item a run's trust was decided from: what the run kept, or the author id its input carries when it was stored before runs kept more.
 * @param intake What the run kept of its item, if it kept it.
 * @param input The input the retry starts with.
 * @returns The item, or undefined when the run has no item, as a run from the web, Chat or a comment.
 */
function keptItem(
  intake: z.output<typeof retriedSettings>['intake'],
  input: JsonValue,
): KeptItem | undefined {
  if (intake !== undefined) {
    const author = { id: intake.author.id, email: intake.author.email };
    return { item: { author, assignedToEdgar: intake.assigned === true }, before: false };
  }
  const own = inputAuthor.safeParse(input);
  if (!own.success) return undefined;
  return { item: { author: { id: own.data.item.authorId, email: undefined } }, before: true };
}

/**
 * Builds the trust rules of a run's feed as intake builds them, from the feed as it stands now.
 * @param open The transaction.
 * @param projectId The run's project.
 * @param name The feed's name.
 * @param live The grants now, and the extension of each mount.
 * @returns The rules, undefined when the feed or its mount is gone, or the corrupt feed row.
 */
async function feedRules(
  open: DatabaseTransaction,
  projectId: string,
  name: string,
  live: LiveAccess,
): Promise<Result<TrustRules | undefined, CorruptRow>> {
  const row = await open
    .selectFrom('feeds')
    .innerJoin('projects', 'projects.id', 'feeds.project_id')
    .select(['feeds.id', 'feeds.extension', 'feeds.settings', 'projects.slug'])
    .where('feeds.project_id', '=', projectId)
    .where('feeds.name', '=', name)
    .orderBy('feeds.created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (row === undefined) return ok(undefined);
  const feed = parseRow(feedRow, 'feeds', row.id, row);
  if (!feed.ok) return feed;
  const kind = live.kinds.get(feed.value.extension);
  return ok(kind === undefined ? undefined : rulesOf({ ...feed.value, kind }, live));
}

/**
 * Sets a trust where a run carries it: the mode of its settings, and the `trust` of its input when the input has one.
 * @param settings The run's settings.
 * @param input The input the retry starts with.
 * @param trust The trust.
 * @returns The settings and input.
 */
function carrying(settings: JsonValue, input: JsonValue, trust: Trust): Retrusted {
  const mode = trust === 'team' ? 'feeder_team' : 'feeder_outside';
  const kept = jsonObject.safeParse(settings);
  const own = jsonObject.safeParse(input);
  return {
    settings: kept.success ? { ...kept.data, mode } : settings,
    input: own.success && 'trust' in own.data ? { ...own.data, trust } : input,
    changed: true,
  };
}

/**
 * Decides a retry's trust again from the run's item with the grants live now, by the rules intake builds, so a grant an Admin added or removed since counts: trust may go up or down. A run with no item keeps its trust, and so does one stored before runs kept their item's author, unless its author's id alone now makes it a team run.
 * shortcut: a run stored before runs kept their item's author is only ever raised, since its author's email and assignment are unknown; drop that path once such runs are past retention.
 * @param open The transaction.
 * @param run The run retried: its project and settings.
 * @param input The input the retry starts with.
 * @param live The grants now, and the extension of each mount.
 * @returns The settings and input to start with, or the corrupt feed row.
 */
export async function retrust(
  open: DatabaseTransaction,
  run: { readonly project_id: string; readonly settings: JsonValue },
  input: JsonValue,
  live: LiveAccess,
): Promise<Result<Retrusted, CorruptRow>> {
  const same = ok({ settings: run.settings, input, changed: false });
  const kept = retriedSettings.safeParse(run.settings);
  if (!kept.success) return same;
  const found = keptItem(kept.data.intake, input);
  if (found === undefined) return same;
  const home = kept.data.feed_project ?? run.project_id;
  const rules = await feedRules(open, home, kept.data.feed, live);
  if (!rules.ok) return rules;
  if (rules.value === undefined) return same;
  const trust = trustOf(found.item, rules.value);
  const was: Trust = kept.data.mode === 'feeder_team' ? 'team' : 'outside';
  if (trust === was || (found.before && trust === 'outside')) return same;
  return ok(carrying(run.settings, input, trust));
}
