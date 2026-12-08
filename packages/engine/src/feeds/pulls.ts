import {
  inBackground,
  ok,
  projectId,
  runId,
  type Forge,
  type Problem,
  type PullRequest,
  type RepositoryName,
  type Result,
  type RunId,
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
import { cardClosedSignal, partEndedSignal, pullSignal, sendSignal } from '../store/signals';
import { settleKept, StoredFeed, storeComments, takeHeld } from './comments';
import type { CommentFeed, CommentOptions } from './intake';
import {
  boundsOf,
  claimChecks,
  claimSweep,
  leaseSeconds,
  mayStart,
  releaseChecks,
  type ClaimBounds,
} from './due';
import { faultOf, troubled, type WatchFailure, type WatchFault } from './faults';
import { feedHome } from './moves';
import { attemptsOf, writerUnderWay } from './revisions';

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[A-Za-z0-9_.-]{1,100}$/;

/** The input of a step that waits on `pull.closed`: which forge mount, repository and pull request to watch, and with `announce`, whether nobody was told of the pull request yet, so the wait also ends once a person marks it ready for review; a watch kept before it said so listens too, so its run decides once; and with `parts`, that its run is one member of a change across repositories, so the watch also reads the endings the other members kept on it. With `asked`, its run already decided whether a draft owes a question, so a draft gets no word of its own; a watch kept before it said so hears its draft once per head, so its run decides. With `remindAt`, the time its run reminds a person of the question its draft asked, once. With `until`, when the wait ends, kept as its run waits again after a word, so a wake never restarts it. */
export const PullWatch = z.strictObject({
  mount: z.string().min(1).max(63),
  repository: z.custom<RepositoryName>(
    (value) => typeof value === 'string' && repositoryPattern.test(value),
  ),
  number: z.int().min(1),
  announce: z.boolean().exactOptional(),
  parts: z.literal(true).exactOptional(),
  asked: z.literal(true).exactOptional(),
  remindAt: z.iso.datetime({ offset: true }).exactOptional(),
  until: z.iso.datetime({ offset: true }).exactOptional(),
});

/** What of a watch decides the word on an open pull request. */
type WordWatch = Pick<z.output<typeof PullWatch>, 'announce' | 'asked' | 'remindAt'>;

/** A signal's dedupe key and payload. */
type Word = { readonly dedupeKey: string; readonly payload: JsonValue };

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
  /** Tells everyone of the pull request of a run that ended while a person might still mark it ready; with none, ended runs are not watched. */
  readonly late?: LateAnnounce | undefined;
}

/** A run waiting on a signal: its id, its waiting step's input, when it first waited at that step, its project, the feed that started it and the project that owns that feed. */
interface WaitingRow {
  readonly runId: string;
  readonly input: unknown;
  readonly projectId: string;
  readonly project: string;
  readonly feed: string | null;
  readonly home: string;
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
          feedHome('runs').as('home'),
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
 * What the forge's word on a watched pull request tells its run: merged or closed ends the wait; an open one that conflicts with its base wakes it to catch up, once per head; an open one ready for review wakes it once, unless its watch says it was announced, so its run announces it if nobody was told; a draft whose watch has not asked about it wakes it once per head, so its run decides whether it owes a question; a reminder its watch set wakes it once when due, as `heldWord` says; any other open one, as one whose mergeable state is unknown while the forge works it out, waits for the next pass.
 * @param pull The pull request as the forge reports it.
 * @param watch What the watch says: whether nobody was told of the pull request yet, a watch that does not say listening, whether its run asked about its draft, and when it reminds.
 * @param now The time of the pass.
 * @returns The signal's dedupe key and payload, or undefined while the run keeps waiting.
 */
export function wordOf(pull: PullRequest, watch: WordWatch, now: Date): Word | undefined {
  const { number, state, url } = pull;
  if (state === 'open' && pull.mergeable === 'conflicting')
    return {
      dedupeKey: `${number}:conflicting:${pull.headSha}`,
      payload: { number, state: 'conflicting', url, head: pull.headSha },
    };
  if (state === 'open' && !pull.draft && watch.announce !== false)
    return {
      dedupeKey: `${number}:ready`,
      payload: { number, state: 'ready', url, head: pull.headSha },
    };
  if (state === 'open') return heldWord(pull, watch, now);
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
 * The word on an open pull request beyond a conflict and a ready one: once the watch's reminder is due, or at once when a watch that reminds sees it no longer a draft, one reminder, saying whether it is still a draft; else, for a draft whose watch has not asked about it, one word per head.
 * @param pull The open pull request.
 * @param watch What the watch says.
 * @param now The time of the pass.
 * @returns The word, or undefined while the run keeps waiting.
 */
function heldWord(pull: PullRequest, watch: WordWatch, now: Date): Word | undefined {
  const { number, url, headSha: head } = pull;
  const { remindAt } = watch;
  if (remindAt !== undefined && (!pull.draft || Date.parse(remindAt) <= now.getTime()))
    return {
      dedupeKey: `${number}:remind:${remindAt}`,
      payload: { number, state: 'remind', url, head, draft: pull.draft },
    };
  if (!pull.draft || watch.asked === true) return undefined;
  return { dedupeKey: `${number}:draft:${head}`, payload: { number, state: 'draft', url, head } };
}

/**
 * Finds the feed that started a run, live in the project that owns it, as the comment intake reads it, in the run's own project, so a run moved to a project that reads no feed of its item's mount still hears its pull request: answer runs are left out, since their replies would go to that feed's card rather than the pull request, so a comment here only revises the run or answers its question.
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
    .select(['feeds.id as feed_id', 'feeds.extension', 'feeds.name'])
    .select(['feeds.settings', 'feeds.created_at'])
    .where('feeds.project_id', '=', row.home)
    .where('feeds.name', '=', row.feed)
    .where('feeds.archived_at', 'is', null)
    .orderBy('feeds.created_at', 'desc')
    .executeTakeFirst();
  const parsed = StoredFeed.safeParse(
    found === undefined ? undefined : { ...found, project_id: row.projectId, slug: row.project },
  );
  if (!parsed.success) return undefined;
  const home = row.home === row.projectId ? {} : { home: projectId.parse(row.home) };
  return { ...parsed.data, ...home, kind, settings: { ...parsed.data.settings, mentions: [] } };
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
 * The word an open pull request whose watch names parts gets once another member of its run's change kept an ending on the run, or on the first attempt it retries, that no step took yet: one per ending, so the run judges its change again once for each.
 * @param database The typed database.
 * @param row The waiting run.
 * @param pull The pull request as the forge reports it.
 * @returns The signal's dedupe key and payload, undefined while no ending waits, or the database failure.
 */
async function partWord(
  database: Database,
  row: WaitingRow,
  pull: PullRequest,
): Promise<
  Result<{ readonly dedupeKey: string; readonly payload: JsonValue } | undefined, DatabaseFailure>
> {
  const kept = await transaction(database, async (open) => {
    const first = (await attemptsOf(open, runId.parse(row.runId))).at(-1);
    if (first === undefined) return ok(undefined);
    const signal = await open
      .selectFrom('signals')
      .select('id')
      .where('run_id', '=', first)
      .where('name', '=', partEndedSignal)
      .where('status', '=', 'kept')
      .orderBy('created_at')
      .orderBy('id')
      .executeTakeFirst();
    return ok(signal?.id);
  });
  if (!kept.ok || kept.value === undefined) return kept.ok ? ok(undefined) : kept;
  const { number, url, headSha } = pull;
  return ok({
    dedupeKey: `${number}:part:${kept.value}`,
    payload: { number, state: 'part_ended', url, head: headSha, draft: pull.draft },
  });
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
 * Reads one watched pull request and signals its run once the forge says it was merged, closed, conflicts with its base, or, for one nobody was told of yet, is ready for review, or is a draft its run has not asked about, or once the run's reminder is due, as `wordOf` says, or, for one still open whose watch names parts, once another member of its run's change kept an ending no step took yet; a watch with no parts reads no ending.
 * @param database The typed database.
 * @param row The waiting run and its step input.
 * @param options The forges, release and stop signal.
 * @returns 'open' while it keeps waiting, 'closed' once signalled, or the fault when the input, the forge mount, the read, the part endings, the comments or the send failed.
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
  const own = wordOf(pull.value, watch.data, new Date());
  const told =
    own === undefined && watch.data.parts === true
      ? await partWord(database, row, pull.value)
      : ok(own);
  if (!told.ok) return faultOf('part_ended', told.error);
  const word = told.value;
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
 * One watch pass, whose forge calls are background work: first, once per interval across every worker, the comments kept for busy runs that nothing else will take are acted on, as `settleKept` says, each run on its own so one that fails is reported and never stops the pass (when even the claim of the sweep or the list of those runs cannot be read, the claim of waiting runs right after reports the database failure); then each run waiting on `pull.closed` whose check is due is claimed under a lease, so one worker checks it per interval, the pass starting no check that could outlive the lease, and gets the forge's word on its pull request; merged, closed, a conflict, a person marking ready a pull request nobody was told of yet, or an ending another part of the run's change kept on it sends the signal once, so the run goes on and decides; on one still open, the comments kept for it are taken and the comments written since the wait began go to the comment intake. A run the pass did not check, as when it stopped for its budget or a shutdown, or whose check a shutdown cut off, which counts as no failure, is due again at once.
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
  if (options.late !== undefined) {
    const later = { ...quiet, announce: options.late, bounds, startedAt };
    const late = await watchLate(database, later);
    if (!late.ok) return late;
    tally.checked += late.value.checked;
    failures.push(...late.value.failures);
  }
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

/** How long after a run ends a watch that still asks to hear its pull request marked ready goes on. */
export const lateWatchDays = 14;

/** Tells everyone of an ended run's pull request, in the transaction given, now that a person marked it ready. */
export type LateAnnounce = (
  open: DatabaseTransaction,
  run: RunId,
  pull: PullRequest,
) => Promise<void>;

/** What one pass over ended runs did: runs read, announced, and those whose read failed, with why. */
interface LateTally {
  readonly checked: number;
  readonly announced: number;
  readonly failures: readonly WatchFailure[];
}

/** The prefix of the key an ended run's check is kept under in `watch_sweeps`, apart from the merge watch's own rows. */
const lateKey = 'end:';

/** When an ended run is checked next: one interval on, at a rate limit's reset, or never again. */
type Next = 'interval' | 'never' | Date;

/**
 * Claims the runs that failed in the last `lateWatchDays` days, as when CI stopped or the merge wait timed out, never a run a person cancelled, whose newest watch, a waiting step's or the one its end kept, still asks to hear its pull request marked ready, as `claimChecks` claims waiting runs: leased under SKIP LOCKED, so one worker checks each per interval, and least recently checked first, so none starves; a run whose watch stopped for good is never due. Each run's check is kept under its own `end:` key in `watch_sweeps`, never in the merge watch's `watch_checks`, so the end of this watch never touches what the merge watch reads. A stopped run's key stays while the run is inside the window, so it is never read again, and goes once the run leaves the window, is deleted or moves again.
 * @param open The claim's transaction.
 * @param bounds The most runs to claim, the interval and one check's budget.
 * @returns Each claimed run with its watch.
 */
async function claimLate(
  open: DatabaseTransaction,
  bounds: ClaimBounds,
): Promise<readonly { readonly run_id: string; readonly watch: unknown }[]> {
  const lease = leaseSeconds(bounds);
  await sql`
    DELETE FROM watch_sweeps w
    WHERE starts_with(w.name, ${lateKey})
      AND NOT EXISTS (
        SELECT 1 FROM runs r
        WHERE r.id = substr(w.name, ${lateKey.length + 1})::uuid
          AND r.finished_at > now() - make_interval(days => ${lateWatchDays})
      )`.execute(open);
  const claimed = await sql<{ readonly run_id: string; readonly watch: unknown }>`
    WITH due AS (
      SELECT r.id, l.watch FROM runs r
      LEFT JOIN watch_sweeps w ON w.name = ${lateKey} || r.id::text
      CROSS JOIN LATERAL (
        SELECT coalesce(s.input -> 'watch', s.input) AS watch FROM steps s
        WHERE s.run_id = r.id AND coalesce(s.input -> 'watch', s.input) ? 'announce'
        ORDER BY s.iteration DESC, s.seq DESC LIMIT 1
      ) l
      WHERE r.status = 'failed'
        AND r.finished_at > now() - make_interval(days => ${lateWatchDays})
        AND l.watch -> 'announce' = 'true'::jsonb
        AND (w.due_at IS NULL OR w.due_at <= now())
      ORDER BY w.due_at NULLS FIRST, r.finished_at, r.id
      LIMIT ${bounds.limit}
      FOR NO KEY UPDATE OF r SKIP LOCKED
    ), leased AS (
      INSERT INTO watch_sweeps (name, due_at)
      SELECT ${lateKey} || id::text, now() + make_interval(secs => ${lease}) FROM due
      ON CONFLICT (name) DO UPDATE SET due_at = EXCLUDED.due_at WHERE watch_sweeps.due_at <= now()
      RETURNING name
    )
    SELECT due.id AS run_id, due.watch FROM due JOIN leased ON leased.name = ${lateKey} || due.id::text`.execute(
    open,
  );
  return claimed.rows;
}

/**
 * One pass over ended runs whose pull request nobody was told of, on the pull watch's lease and budget: a pull request a person marked ready is announced once through `announce`, and its watch stops; a merged or closed one, one the forge cannot find or refuses for good, and a watch that does not parse stop too; a draft, or a read that failed for now, is due one interval later, and a rate limit puts it off until its reset without counting as a failure.
 * @param database The typed database.
 * @param options The forges, the announcement, the stop signal, the bounds and when the pass started.
 * @returns The tally, or the database failure of the claim.
 */
async function watchLate(
  database: Database,
  options: {
    readonly forges: ReadonlyMap<string, Forge>;
    readonly announce: LateAnnounce;
    readonly signal: AbortSignal;
    readonly bounds: ClaimBounds;
    readonly startedAt: number;
  },
): Promise<Result<LateTally, DatabaseFailure>> {
  const rows = await transaction(database, async (open) =>
    ok(await claimLate(open, options.bounds)),
  );
  if (!rows.ok) return rows;
  const tally = { checked: 0, announced: 0, failures: new Array<WatchFailure>() };
  for (const row of rows.value) {
    const fresh =
      !options.signal.aborted && mayStart(options.bounds, options.startedAt, Date.now());
    const next = fresh ? await checkLate(database, row, options, tally) : 'interval';
    const due = await dueAgain(database, row.run_id, fresh ? next : new Date(), options.bounds);
    if (!due.ok) return due;
  }
  return ok(tally);
}

/**
 * Checks one ended run's pull request and announces it when a person marked it ready.
 * @param database The typed database.
 * @param row The run and its watch.
 * @param options The forges, the announcement and the stop signal.
 * @param tally What the pass did so far, which this check adds to.
 * @returns When the run is checked next.
 */
async function checkLate(
  database: Database,
  row: { readonly run_id: string; readonly watch: unknown },
  options: {
    readonly forges: ReadonlyMap<string, Forge>;
    readonly announce: LateAnnounce;
    readonly signal: AbortSignal;
  },
  tally: { checked: number; announced: number; failures: WatchFailure[] },
): Promise<Next> {
  const watch = PullWatch.safeParse(row.watch);
  const forge = watch.success ? options.forges.get(watch.data.mount) : undefined;
  if (!watch.success || forge === undefined) return 'never';
  tally.checked += 1;
  const pull = await forge.pull(watch.data.repository, watch.data.number, options.signal);
  if (!pull.ok) {
    const fault = faultOf('pull', pull.error);
    if (fault.limited === true) return fault.retryAt ?? 'interval';
    tally.failures.push({ ...fault, runId: row.run_id });
    return pull.error.retry === 'temporary' ? 'interval' : 'never';
  }
  if (pull.value.state !== 'open') return 'never';
  if (pull.value.draft) return 'interval';
  const run = runId.parse(row.run_id);
  const told = await transaction(database, async (open) =>
    ok(await options.announce(open, run, pull.value)),
  );
  if (!told.ok) {
    tally.failures.push({ ...faultOf('send', told.error), runId: row.run_id });
    return 'interval';
  }
  tally.announced += 1;
  return 'never';
}

/**
 * Sets when an ended run is checked again: one interval on, at a given time, or never, which stops its watch for good.
 * @param database The typed database.
 * @param run The run.
 * @param next When.
 * @param bounds The interval.
 * @returns Nothing, or the database failure.
 */
function dueAgain(
  database: Database,
  run: string,
  next: Next,
  bounds: ClaimBounds,
): Promise<Result<void, DatabaseFailure>> {
  const at =
    next === 'never'
      ? sql<Date>`'infinity'::timestamptz`
      : next === 'interval'
        ? sql<Date>`now() + make_interval(secs => ${bounds.seconds})`
        : sql<Date>`${next}::timestamptz`;
  return transaction(database, async (open) => {
    await open
      .updateTable('watch_sweeps')
      .set({ due_at: at })
      .where('name', '=', `${lateKey}${run}`)
      .execute();
    return ok(undefined);
  });
}
