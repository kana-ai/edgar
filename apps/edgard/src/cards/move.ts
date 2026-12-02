import type { CardPorts } from '@edgar/extension-workflows';
import { memberId, microUsd, ok, projectId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { createRun, feedSettings, type FeedSettings } from '@edgar/engine';
import { z } from 'zod';

/** What a team item's run keeps of the feed that started it, as a move reads it: a machine-written item's run names its source, and a person's card names its author. */
const TeamRun = z.looseObject({
  mode: z.literal('feeder_team'),
  feed: z.string().min(1),
  tracker: z.string().min(1),
  source: z.string().min(1).nullish(),
});

/** The author a person's card names in its run's settings. */
const CardAuthor = z.looseObject({
  intake: z.looseObject({ author: z.looseObject({ id: z.string().min(1) }) }),
});

/**
 * Tells whether another project's feed takes the item as the team's: a team feed takes any team item, and for a person's card a feed that judges by author takes it unless it names team authors and none of them starts the author's id. A machine-written finding has no person behind it, so only a team feed takes it.
 * @param read The other feed's settings.
 * @param author The id of the person who wrote the card, none for a machine-written finding.
 * @returns True when the feed takes it as the team's.
 */
function trusts(read: FeedSettings, author: string | undefined): boolean {
  if (read.trust === 'team') return true;
  if (author === undefined) return false;
  return read.team_authors?.some((start) => author.startsWith(start)) ?? true;
}

/** A feed of another project a finding can be moved to. */
interface Place {
  readonly project: string;
  readonly projectId: string;
  readonly feed: string;
}

/**
 * Reads a run and the other projects its team item can be moved to: those whose active feed reads the same mount into the same workflow and tracker, takes the item as the team's, and never ran it. A batch and a retry have none.
 * @param open The transaction.
 * @param run The run.
 * @returns The run, its settings and the places, none when the finding cannot be moved.
 */
async function placesOf(open: DatabaseTransaction, run: string) {
  const parent = await open
    .selectFrom('runs')
    .selectAll()
    .where('id', '=', run)
    .executeTakeFirstOrThrow();
  const settings = TeamRun.safeParse(parent.settings);
  const none = { parent, settings: undefined, key: '', places: [] };
  if (!settings.success || 'batch' in settings.data || parent.ticket === null) return none;
  const own = await open
    .selectFrom('feeds')
    .select('extension')
    .where('project_id', '=', parent.project_id)
    .where('name', '=', settings.data.feed)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  const key = `${own?.extension ?? ''}:${parent.ticket}`;
  if (own === undefined || parent.trigger_key !== key) return none;
  const rows = await open
    .selectFrom('feeds')
    .innerJoin('projects', 'projects.id', 'feeds.project_id')
    .select(['projects.slug', 'feeds.project_id', 'feeds.name', 'feeds.settings'])
    .where('feeds.extension', '=', own.extension)
    .where('feeds.archived_at', 'is', null)
    .where('feeds.status', '=', 'active')
    .where('projects.archived_at', 'is', null)
    .where((where) =>
      where.not(
        where.exists(
          where
            .selectFrom('runs')
            .select('runs.id')
            .whereRef('runs.project_id', '=', 'feeds.project_id')
            .where('runs.trigger_key', '=', key),
        ),
      ),
    )
    .orderBy('feeds.created_at')
    .execute();
  const written = CardAuthor.safeParse(parent.settings);
  const author =
    (settings.data.source ?? undefined) === undefined && written.success
      ? written.data.intake.author.id
      : undefined;
  const places = rows.flatMap((row): Place[] => {
    const { data: read } = feedSettings.safeParse(row.settings);
    const same = read?.workflow === parent.workflow && read.tracker === settings.data.tracker;
    if (!same || !trusts(read, author)) return [];
    return [{ project: row.slug, projectId: row.project_id, feed: row.name }];
  });
  return { parent, settings: settings.data, key, places };
}

/**
 * Builds the port that lists the other projects a run's finding can be moved to.
 * @returns The port.
 */
export function movableOf(): CardPorts['movable'] {
  return async (context) => {
    const { places } = await placesOf(context.transaction, context.runId);
    return [...new Set(places.map((place) => place.project))];
  };
}

/**
 * Builds the port that moves a run's finding: a run of the same workflow, item, title, budget and deadline starts in the other project, under that project's own feed and the finding's own key, so replies, closes and later versions of the finding follow it there.
 * @returns The port.
 */
export function moveOf(): CardPorts['move'] {
  return async (context, move) => {
    const open = context.transaction;
    const { parent, settings, key, places } = await placesOf(open, context.runId);
    const place = places.find((each) => each.project === move.project);
    if (settings === undefined || place === undefined) return ok(false);
    const run = await createRun(open, {
      projectId: projectId.parse(place.projectId),
      workflow: { name: parent.workflow, fingerprint: parent.workflow_fingerprint },
      release: parent.release,
      triggerKey: key,
      title: parent.title,
      ticket: parent.ticket,
      requestedBy: parent.requested_by === null ? null : memberId.parse(parent.requested_by),
      budget: microUsd.parse(parent.budget_micro_usd),
      deadline: parent.deadline_at,
      settings: { ...settings, feed: place.feed },
      input: move.input,
      actor: { kind: 'engine', id: 'move' },
    });
    if (!run.created) return ok(false);
    await open
      .updateTable('feed_items')
      .set({ run_id: run.runId })
      .where('run_id', '=', context.runId)
      .execute();
    return ok(true);
  };
}
