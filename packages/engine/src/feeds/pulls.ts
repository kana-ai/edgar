import {
  ok,
  projectId,
  runId,
  type Forge,
  type PullRequest,
  type RepositoryName,
  type Result,
} from '@edgar/core';
import {
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
  type JsonValue,
} from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { owe } from '../delivery/owe';
import { cardClosedSignal, pullSignal, sendSignal } from '../store/signals';
import { storeComments, type CommentFeed, type CommentOptions } from './comments';
import { feedSettings } from './sync';

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[A-Za-z0-9_.-]{1,100}$/;

/** The input of a step that waits on `pull.closed`: which forge mount, repository and pull request to watch. */
export const PullWatch = z.strictObject({
  mount: z.string().min(1).max(63),
  repository: z.custom<RepositoryName>(
    (value) => typeof value === 'string' && repositoryPattern.test(value),
  ),
  number: z.int().min(1),
});

/** What one watch pass did: pull requests read, runs signalled on a merge, a close or a conflict, and reads or sends that failed. */
export interface PullTally {
  readonly checked: number;
  readonly closed: number;
  readonly failed: number;
}

/** What a watch pass needs to read the comments on the pull requests it watches: the comment intake's options, and each forge mount's extension, which says how an author's id maps to a person. */
interface WatchIntake {
  readonly comments: CommentOptions;
  readonly kinds: ReadonlyMap<string, string>;
}

/** The forges by mount id, the release that sends, the stop signal, how many waiting runs one pass reads, and the comment intake; with none, the watch reads no comments. */
export interface WatchOptions {
  readonly forges: ReadonlyMap<string, Forge>;
  readonly release: string;
  readonly signal: AbortSignal;
  readonly limit: number;
  readonly intake?: WatchIntake | undefined;
}

/** A run waiting on a signal: its id, its waiting step's input and start, its project, and the feed that started it. */
interface WaitingRow {
  readonly runId: string;
  readonly input: unknown;
  readonly projectId: string;
  readonly feed: string | null;
  readonly since: Date;
}

/** The feed row a run's comments are stored under. */
const RunFeed = z.object({
  feed_id: z.string(),
  project_id: projectId,
  extension: z.string(),
  name: z.string(),
  slug: z.string(),
  created_at: z.date(),
  settings: feedSettings,
});

/**
 * Reads the runs waiting on a signal with the input of their waiting step, least recently changed first.
 * @param database The typed database.
 * @param signal The signal they wait on.
 * @param limit The most runs to read.
 * @returns The runs and step inputs, or the database failure.
 */
export function waitingRuns(database: Database, signal: string, limit: number) {
  return transaction(database, async (open) =>
    ok(
      await open
        .selectFrom('runs')
        .innerJoin('steps', (join) =>
          join
            .onRef('steps.run_id', '=', 'runs.id')
            .on('steps.status', '=', 'waiting')
            .on('steps.kind', '=', 'wait'),
        )
        .select([
          'runs.id as runId',
          'steps.input as input',
          'runs.project_id as projectId',
          'steps.created_at as since',
          sql<string | null>`runs.settings->>'feed'`.as('feed'),
        ])
        .where('runs.status', '=', 'waiting')
        .where('runs.wait_signal', '=', signal)
        .orderBy('runs.updated_at')
        .limit(limit)
        .execute(),
    ),
  );
}

/**
 * What the forge's word on a watched pull request tells its run: merged or closed ends the wait; an open one that conflicts with its base wakes it to catch up, once per head; an open one that merges, or whose mergeable state is unknown, as while the forge works it out, waits for the next pass.
 * @param pull The pull request as the forge reports it.
 * @returns The signal's dedupe key and payload, or undefined while the run keeps waiting.
 */
export function wordOf(
  pull: PullRequest,
): { readonly dedupeKey: string; readonly payload: JsonValue } | undefined {
  const { number, state, url } = pull;
  if (state === 'open')
    return pull.mergeable === 'conflicting'
      ? {
          dedupeKey: `${number}:conflicting:${pull.headSha}`,
          payload: { number, state: 'conflicting', url, head: pull.headSha },
        }
      : undefined;
  return {
    dedupeKey: `${number}:${state}`,
    payload: {
      number,
      state,
      url,
      ...(pull.mergeCommit === undefined ? {} : { mergeCommit: pull.mergeCommit }),
    },
  };
}

/**
 * Finds the feed that started a run, live in its project, as the comment intake reads it: answer runs are left out, since their replies would go to that feed's card rather than the pull request, so a comment here only revises the run or answers its question.
 * @param open The transaction.
 * @param row The waiting run.
 * @param kind The forge mount's extension, by which an author's id maps to a person.
 * @returns The feed, or undefined when the run names none that is live.
 */
async function feedOfRun(
  open: DatabaseTransaction,
  row: WaitingRow,
  kind: string,
): Promise<CommentFeed | undefined> {
  if (row.feed === null) return undefined;
  const found = await open
    .selectFrom('feeds')
    .innerJoin('projects', 'projects.id', 'feeds.project_id')
    .select(['feeds.id as feed_id', 'feeds.project_id', 'feeds.extension', 'feeds.name'])
    .select(['feeds.settings', 'feeds.created_at', 'projects.slug'])
    .where('feeds.project_id', '=', row.projectId)
    .where('feeds.name', '=', row.feed)
    .where('feeds.archived_at', 'is', null)
    .orderBy('feeds.created_at', 'desc')
    .executeTakeFirst();
  const parsed = RunFeed.safeParse(found);
  if (!parsed.success) return undefined;
  return { ...parsed.data, kind, settings: { ...parsed.data.settings, mentions: [] } };
}

/**
 * Reads the comments on a watched pull request written since its wait began and hands them to the comment intake under the feed that started the run, so a review there revises the run even when its card came from another tracker, with the forge's mount, so the reply goes to the pull request; a comment is stored once by its id, so each pass may read it again.
 * @param database The typed database.
 * @param row The waiting run.
 * @param watch The pull request it watches.
 * @param forge The forge that holds it.
 * @param options The comment intake, when there is one, and the stop signal.
 * @returns False when the read or the store failed.
 */
async function heard(
  database: Database,
  row: WaitingRow,
  watch: z.output<typeof PullWatch>,
  forge: Forge,
  options: WatchOptions,
): Promise<boolean> {
  const { intake } = options;
  if (intake === undefined || forge.comments === undefined) return true;
  const read = await forge.comments(watch.repository, watch.number, row.since, options.signal);
  if (!read.ok) return false;
  if (read.value.length === 0) return true;
  const kind = intake.kinds.get(watch.mount) ?? watch.mount;
  const stored = await transaction(database, async (open) => {
    const found = await feedOfRun(open, row, kind);
    if (found === undefined) return ok(0);
    const feed = { ...found, mount: watch.mount };
    const outcomes = await storeComments(
      open,
      feed,
      read.value,
      intake.comments,
      new Map([[feed.slug, feed]]),
    );
    return ok(outcomes.length);
  });
  return stored.ok;
}

/** What an open pull request is told once its card closed upstream. */
const cardClosedText =
  'The card this pull request was opened for was closed upstream. I left the pull request open, since the change may still be wanted: check that it is still needed before you merge it, or close it.';

/**
 * Owes an open pull request one comment that its card closed upstream, once a poll kept that signal on its run; a merged or closed pull request never comes here, so a merge that closed the card says nothing.
 * @param database The typed database.
 * @param row The waiting run.
 * @param watch The pull request it watches.
 * @returns False when the read or the write failed.
 */
async function toldClosed(
  database: Database,
  row: WaitingRow,
  watch: z.output<typeof PullWatch>,
): Promise<boolean> {
  const run = runId.parse(row.runId);
  const write = {
    extension: watch.mount,
    target: `${watch.repository}#${watch.number}`,
    slot: `comment:card_closed:${run}`,
  };
  const told = await transaction(database, async (open) => {
    const kept = await open
      .selectFrom('signals')
      .select('id')
      .where('run_id', '=', run)
      .where('name', '=', cardClosedSignal)
      .executeTakeFirst();
    const owed = await open
      .selectFrom('owed_writes')
      .select('id')
      .where('extension', '=', write.extension)
      .where('target', '=', write.target)
      .where('slot', '=', write.slot)
      .executeTakeFirst();
    if (kept !== undefined && owed === undefined)
      await owe(open, { ...write, desired: cardClosedText, runId: run });
    return ok(undefined);
  });
  return told.ok;
}

/**
 * Reads one watched pull request and signals its run once the forge says it was merged, closed or conflicts with its base.
 * @param database The typed database.
 * @param row The waiting run and its step input.
 * @param options The forges, release and stop signal.
 * @returns 'open' while it keeps waiting, 'closed' once signalled, 'failed' when the input, the read, the comments or the send failed.
 */
async function watchOne(
  database: Database,
  row: WaitingRow,
  options: WatchOptions,
): Promise<'open' | 'closed' | 'failed'> {
  const watch = PullWatch.safeParse(row.input);
  const forge = watch.success ? options.forges.get(watch.data.mount) : undefined;
  if (!watch.success || forge === undefined) return 'failed';
  const pull = await forge.pull(watch.data.repository, watch.data.number, options.signal);
  if (!pull.ok) return 'failed';
  const word = wordOf(pull.value);
  if (word === undefined) {
    if (!(await toldClosed(database, row, watch.data))) return 'failed';
    return (await heard(database, row, watch.data, forge, options)) ? 'open' : 'failed';
  }
  const sent = await transaction(database, (open) =>
    sendSignal(open, {
      runId: runId.parse(row.runId),
      name: pullSignal,
      ...word,
      sender: { kind: 'engine', id: 'pulls' },
      release: options.release,
    }),
  );
  return sent.ok ? 'closed' : 'failed';
}

/**
 * One watch pass: each run waiting on `pull.closed` gets the forge's word on its pull request; merged, closed or a conflict sends the signal once, so the run goes on and decides; on one still open, the comments written since the wait began go to the comment intake.
 * @param database The typed database.
 * @param options The forges, release, stop signal and pass size.
 * @returns The tally, or the database failure of the read.
 */
export async function watchPulls(
  database: Database,
  options: WatchOptions,
): Promise<Result<PullTally, DatabaseFailure>> {
  const rows = await waitingRuns(database, pullSignal, options.limit);
  if (!rows.ok) return rows;
  const tally = { checked: 0, closed: 0, failed: 0 };
  for (const row of rows.value) {
    if (options.signal.aborted) break;
    const outcome = await watchOne(database, row, options);
    tally.checked += 1;
    if (outcome === 'closed') tally.closed += 1;
    if (outcome === 'failed') tally.failed += 1;
  }
  return ok(tally);
}
