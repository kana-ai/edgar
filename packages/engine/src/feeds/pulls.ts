import {
  inBackground,
  ok,
  runId,
  type Forge,
  type Problem,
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
import { settleKept, StoredFeed, storeComments, takeHeld } from './comments';
import type { CommentFeed, CommentOptions } from './intake';
import {
  boundsOf,
  claimChecks,
  claimSweep,
  mayStart,
  releaseChecks,
  type ClaimBounds,
} from './due';
import { faultOf, troubled, type WatchFailure, type WatchFault } from './faults';
import { writerUnderWay } from './revisions';

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[A-Za-z0-9_.-]{1,100}$/;

/** The input of a step that waits on `pull.closed`: which forge mount, repository and pull request to watch, and with `announce`, whether nobody was told of the pull request yet, so the wait also ends once a person marks it ready for review; a watch kept before it said so listens too, so its run decides once. */
export const PullWatch = z.strictObject({
  mount: z.string().min(1).max(63),
  repository: z.custom<RepositoryName>(
    (value) => typeof value === 'string' && repositoryPattern.test(value),
  ),
  number: z.int().min(1),
  announce: z.boolean().exactOptional(),
});

/** What one watch pass did: pull requests read, runs signalled on a merge, a close or a conflict, and the runs whose read or send failed, with why. */
export interface PullTally {
  readonly checked: number;
  readonly closed: number;
  readonly failed: number;
  readonly failures: readonly WatchFailure[];
}

/** What a watch pass needs to read the comments on the pull requests it watches: the comment intake's options, and each forge mount's extension, which says how an author's id maps to a person. */
interface WatchIntake {
  readonly comments: CommentOptions;
  readonly kinds: ReadonlyMap<string, string>;
}

/** The forges by mount id, the release that sends, the stop signal, how many waiting runs one pass claims, and the comment intake; with none, the watch reads no comments. */
export interface WatchOptions {
  readonly forges: ReadonlyMap<string, Forge>;
  readonly release: string;
  readonly signal: AbortSignal;
  readonly limit: number;
  readonly intake?: WatchIntake | undefined;
  /** How long after a check a run, and the sweep of kept comments, is due again, in seconds; 60 unless set. */
  readonly checkSeconds?: number;
  /** How long one check may take, in seconds, for the lease on a claimed batch; 15 unless set. */
  readonly checkBudgetSeconds?: number;
}

/** A run waiting on a signal: its id, its waiting step's input, when it first waited at that step, its project, and the feed that started it. */
interface WaitingRow {
  readonly runId: string;
  readonly input: unknown;
  readonly projectId: string;
  readonly feed: string | null;
  readonly since: Date;
}

/**
 * Claims the runs waiting on a signal whose check is due, as `claimChecks` says, and reads them with the input of their waiting step, when the run first waited at that step, so a wait it came back to after deciding again still reads every comment since the first, and their project's name, least recently changed first.
 * @param database The typed database.
 * @param signal The signal they wait on.
 * @param bounds The most runs to claim, the interval and one check's budget.
 * @returns The claimed runs and step inputs, or the database failure.
 */
export function waitingRuns(database: Database, signal: string, bounds: ClaimBounds) {
  return transaction(database, async (open) => {
    const claimed = await claimChecks(open, signal, bounds);
    if (claimed.length === 0) return ok([]);
    return ok(
      await open
        .selectFrom('runs')
        .innerJoin('steps', (join) =>
          join
            .onRef('steps.run_id', '=', 'runs.id')
            .on('steps.status', '=', 'waiting')
            .on('steps.kind', '=', 'wait'),
        )
        .innerJoin('projects', 'projects.id', 'runs.project_id')
        .select([
          'runs.id as runId',
          'steps.input as input',
          'runs.project_id as projectId',
          'projects.slug as project',
          sql<Date>`(select min(earlier.created_at) from steps earlier where earlier.run_id = runs.id and earlier.name = steps.name)`.as(
            'since',
          ),
          sql<string | null>`runs.settings->>'feed'`.as('feed'),
        ])
        .where('runs.id', 'in', claimed)
        .where('runs.status', '=', 'waiting')
        .where('runs.wait_signal', '=', signal)
        .orderBy('runs.updated_at')
        .execute(),
    );
  });
}

/**
 * What the forge's word on a watched pull request tells its run: merged or closed ends the wait; an open one that conflicts with its base wakes it to catch up, once per head; an open one ready for review wakes it once, unless its watch says it was announced, so its run announces it if nobody was told; any other open one, as one whose mergeable state is unknown while the forge works it out, waits for the next pass.
 * @param pull The pull request as the forge reports it.
 * @param announce Whether nobody was told of the pull request yet, as its watch says; a watch that does not say listens.
 * @returns The signal's dedupe key and payload, or undefined while the run keeps waiting.
 */
export function wordOf(
  pull: PullRequest,
  announce?: boolean,
): { readonly dedupeKey: string; readonly payload: JsonValue } | undefined {
  const { number, state, url } = pull;
  if (state === 'open' && pull.mergeable === 'conflicting')
    return {
      dedupeKey: `${number}:conflicting:${pull.headSha}`,
      payload: { number, state: 'conflicting', url, head: pull.headSha },
    };
  if (state === 'open')
    return announce !== false && !pull.draft
      ? {
          dedupeKey: `${number}:ready`,
          payload: { number, state: 'ready', url, head: pull.headSha },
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
  const parsed = StoredFeed.safeParse(found);
  if (!parsed.success) return undefined;
  return { ...parsed.data, kind, settings: { ...parsed.data.settings, mentions: [] } };
}

/**
 * Reads the comments on a watched pull request written since the run first waited for it, so a comment written while the run decided again after a push is read on its next wait, and hands them to the comment intake under the feed that started the run, so a review there revises the run even when its card came from another tracker, with the forge's mount, so the reply goes to the pull request; a comment is stored once by its id, so each pass may read it again.
 * @param database The typed database.
 * @param row The waiting run.
 * @param watch The pull request it watches.
 * @param forge The forge that holds it.
 * @param options The comment intake, when there is one, and the stop signal.
 * @returns Nothing, or the fault when the read or the store failed.
 */
async function heard(
  database: Database,
  row: WaitingRow,
  watch: z.output<typeof PullWatch>,
  forge: Forge,
  options: WatchOptions,
): Promise<WatchFault | undefined> {
  const { intake } = options;
  if (intake === undefined || forge.comments === undefined) return undefined;
  const read = await forge.comments(watch.repository, watch.number, row.since, options.signal);
  if (!read.ok) return faultOf('comments', read.error);
  if (read.value.length === 0) return undefined;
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
  return stored.ok ? undefined : faultOf('comments_store', stored.error);
}

/** What an open pull request is told once its card closed upstream. */
const cardClosedText =
  'The card this pull request was opened for was closed upstream. I left the pull request open, since the change may still be wanted: check that it is still needed before you merge it, or close it.';

/**
 * Owes an open pull request one comment that its card closed upstream, once a poll kept that signal on its run; a merged or closed pull request never comes here, so a merge that closed the card says nothing.
 * @param database The typed database.
 * @param row The waiting run.
 * @param watch The pull request it watches.
 * @returns Nothing, or the fault when the read or the write failed.
 */
async function toldClosed(
  database: Database,
  row: WaitingRow,
  watch: z.output<typeof PullWatch>,
): Promise<WatchFault | undefined> {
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
  return told.ok ? undefined : faultOf('card_closed', told.error);
}

/**
 * Starts the revision a resting run owes for the comments kept while it was busy, once.
 * @param database The typed database.
 * @param row The waiting run.
 * @param options The comment intake, when there is one.
 * @returns Nothing, or the fault when the store failed.
 */
async function taken(
  database: Database,
  row: WaitingRow,
  options: WatchOptions,
): Promise<WatchFault | undefined> {
  const { intake } = options;
  if (intake === undefined) return undefined;
  const started = await transaction(database, async (open) =>
    ok(await takeHeld(open, runId.parse(row.runId), intake.comments)),
  );
  return started.ok ? undefined : faultOf('comments_store', started.error);
}

/**
 * Reads one watched pull request and signals its run once the forge says it was merged, closed, conflicts with its base, or, for one nobody was told of yet, is ready for review.
 * @param database The typed database.
 * @param row The waiting run and its step input.
 * @param options The forges, release and stop signal.
 * @returns 'open' while it keeps waiting, 'closed' once signalled, or the fault when the input, the forge mount, the read, the comments or the send failed.
 */
async function watchOne(
  database: Database,
  row: WaitingRow,
  options: WatchOptions,
): Promise<'open' | 'closed' | WatchFault> {
  const watch = PullWatch.safeParse(row.input);
  if (!watch.success) return faultOf('input');
  const forge = options.forges.get(watch.data.mount);
  if (forge === undefined) return faultOf('forge_unmounted');
  const pull = await forge.pull(watch.data.repository, watch.data.number, options.signal);
  if (!pull.ok) return faultOf('pull', pull.error);
  const word = wordOf(pull.value, watch.data.announce);
  if (word === undefined)
    return (
      (await toldClosed(database, row, watch.data)) ??
      (await taken(database, row, options)) ??
      (await heard(database, row, watch.data, forge, options)) ??
      'open'
    );
  const sent = await transaction(
    database,
    async (open): Promise<Result<'open' | 'closed', Problem>> => {
      const run = runId.parse(row.runId);
      if (pull.value.state === 'open' && (await writerUnderWay(open, run, true)) !== undefined)
        return ok('open');
      const signalled = await sendSignal(open, {
        runId: run,
        name: pullSignal,
        ...word,
        sender: { kind: 'engine', id: 'pulls' },
        release: options.release,
      });
      return signalled.ok ? ok('closed') : signalled;
    },
  );
  return sent.ok ? sent.value : faultOf('send', sent.error);
}

/**
 * One watch pass, whose forge calls are background work: first, once per interval across every worker, the comments kept for busy runs that nothing else will take are acted on, as `settleKept` says, each run on its own so one that fails is reported and never stops the pass (when even the claim of the sweep or the list of those runs cannot be read, the claim of waiting runs right after reports the database failure); then each run waiting on `pull.closed` whose check is due is claimed under a lease, so one worker checks it per interval, the pass starting no check that could outlive the lease, and gets the forge's word on its pull request; merged, closed, a conflict, or a person marking ready a pull request nobody was told of yet sends the signal once, so the run goes on and decides; on one still open, the comments kept for it are taken and the comments written since the wait began go to the comment intake. A run the pass did not check, as when it stopped for its budget or a shutdown, or whose check a shutdown cut off, which counts as no failure, is due again at once.
 * @param database The typed database.
 * @param options The forges, release, stop signal, pass size, check interval and check budget.
 * @returns The tally, or the database failure of the claim or of giving unchecked runs back.
 */
export async function watchPulls(
  database: Database,
  options: WatchOptions,
): Promise<Result<PullTally, DatabaseFailure>> {
  const bounds = boundsOf(options);
  const startedAt = Date.now();
  const failures: WatchFailure[] = [];
  const kept = await keptFailures(database, options.intake, bounds.seconds);
  failures.push(...kept);
  const rows = await waitingRuns(database, pullSignal, bounds);
  if (!rows.ok) return rows;
  const tally = { checked: 0, closed: 0, failed: 0 };
  const quiet = { ...options, signal: inBackground(options.signal) };
  const after = { release: options.release, seconds: bounds.seconds };
  const unchecked: string[] = [];
  for (const row of rows.value) {
    if (options.signal.aborted || !mayStart(bounds, startedAt, Date.now())) {
      unchecked.push(row.runId);
      continue;
    }
    const outcome = await watchOne(database, row, quiet);
    const fault = typeof outcome === 'object' ? outcome : undefined;
    if (fault !== undefined && options.signal.aborted) {
      unchecked.push(row.runId);
      continue;
    }
    tally.checked += 1;
    if (outcome === 'closed') tally.closed += 1;
    if (fault !== undefined) failures.push({ ...fault, runId: row.runId });
    const trouble = await troubled(database, row.runId, 'pull', fault, after);
    if (trouble !== undefined) failures.push({ ...trouble, runId: row.runId });
  }
  const released = await releaseChecks(database, unchecked);
  if (!released.ok) return released;
  const failed = new Set(failures.map((failure) => failure.runId)).size;
  return ok({ ...tally, failed, failures });
}

/**
 * Settles the comments kept for busy runs, as `settleKept` says, when this worker claims the sweep, which is due once per interval across every worker.
 * @param database The typed database.
 * @param intake The comment intake; with none, nothing is kept to settle.
 * @param seconds How long until the sweep is due again.
 * @returns Each run whose comments could not be settled, with why; none when the sweep was not due or its claim or list failed.
 */
async function keptFailures(
  database: Database,
  intake: WatchIntake | undefined,
  seconds: number,
): Promise<readonly WatchFailure[]> {
  if (intake === undefined) return [];
  const due = await claimSweep(database, 'kept_comments', seconds);
  if (!due.ok || !due.value) return [];
  const settled = await settleKept(database, intake.comments);
  return settled.ok ? settled.value.failures : [];
}
