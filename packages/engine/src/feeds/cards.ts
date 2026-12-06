import {
  err,
  memberId,
  ok,
  problem,
  projectId,
  runId,
  type FeedItem,
  type Feeder,
  type MemberId,
  type Problem,
  type ProjectId,
  type Result,
  type RunId,
} from '@edgar/core';
import {
  jsonb,
  parseRow,
  read,
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';
import { recordAudit } from '../store/audit';
import { cleanedOf } from './items';
import type { Names } from './mirror';
import { namesOf, readersOf } from './naming';
import { startCard, type CardFeed } from './start';
import type { PollOptions } from './types';
import { feedSettings } from './sync';

/** Whether a feed is polled: active, or paused by an Admin. */
export type FeedStatus = 'active' | 'paused';

/** One feed of a project's mount, by its feeder's name, and whether it is polled. */
export interface FeedState {
  readonly name: string;
  readonly status: FeedStatus;
}

/** Turning a project's mount off or on: who does it, none for the server's own command line, and for a pause why, in their words, when they gave a reason. */
export type FeedChange =
  | { readonly status: 'paused'; readonly member: MemberId | null; readonly reason: string | null }
  | { readonly status: 'active'; readonly member: MemberId | null };

/** The feeds of one mount of a project: the project's row and name, and the mount. */
export interface FeedTarget {
  readonly projectId: ProjectId;
  readonly project: string;
  readonly mount: string;
}

/** One card an Admin asks a run for: the project, the mount, when the project has feeders on several, the card's id or link, and who asks, none for the server's own command line. */
export interface CardAsk {
  readonly projectId: ProjectId;
  readonly project: string;
  readonly mount: string | undefined;
  readonly reference: string;
  readonly member: MemberId | null;
}

/** What came of a card request: the run it started or found and whether it started it, or why none started; all null while it waits for a worker. */
export interface CardOutcome {
  readonly runId: RunId | null;
  readonly started: boolean | null;
  readonly failure: Problem | null;
}

/** What one pass over the card requests did. */
export interface CardTally {
  readonly checked: number;
  readonly started: number;
  readonly failed: number;
}

/** How many card requests one pass serves at most. */
const passLimit = 5;

const errorKind = z.enum([
  'invalid',
  'rejected',
  'unauthenticated',
  'denied',
  'not_found',
  'conflict',
  'rate_limited',
  'unavailable',
  'internal',
]);

/** Why a card request started no run, as its row keeps it. */
const storedProblem = z.object({
  code: z.templateLiteral(['error_', z.string()]),
  kind: errorKind,
  message: z.string(),
  fix: z.string(),
});

const outcomeRow = z.strictObject({
  run_id: runId.nullable(),
  started: z.boolean().nullable(),
  failure: storedProblem.nullable(),
});

const claimedRequest = z.strictObject({
  id: z.uuid(),
  reference: z.string().min(1).max(2048),
  feed_id: z.uuid(),
  project_id: projectId,
  extension: z.string(),
  name: z.string(),
  settings: feedSettings,
  status: z.enum(['active', 'paused']),
  slug: z.string(),
  requested_by: memberId.nullable(),
});

type ClaimedRequest = z.output<typeof claimedRequest>;

/**
 * Turns every feed of a project's mount off or on: a paused feed is not polled and keeps its cursor, with who paused it, when and why, and a feed turned on again is due at once, so it reads what changed while it was off; a change of any feed goes in the audit log.
 * shortcut: on a mount several projects share, only the lead project's feed polls, so pausing that one pauses the mount for all of them; pick the next active feed as lead if one project must pause alone.
 * @param open The transaction.
 * @param target The project and the mount.
 * @param change Off with who and why, or on with who.
 * @returns The mount's feeds by name, or error_feed_not_found when the project has no feeder on it.
 */
export async function switchFeeds(
  open: DatabaseTransaction,
  target: FeedTarget,
  change: FeedChange,
): Promise<Result<readonly FeedState[], Problem>> {
  const { status } = change;
  const feeds = await open
    .selectFrom('feeds')
    .select(['id', 'name', 'status'])
    .where('project_id', '=', target.projectId)
    .where('extension', '=', target.mount)
    .where('archived_at', 'is', null)
    .orderBy('name')
    .forUpdate()
    .execute();
  if (feeds.length === 0)
    return err(
      problem(errors, 'error_feed_not_found', {
        project: target.project,
        mount: `the ${target.mount} mount`,
      }),
    );
  const turned = feeds.filter((feed) => feed.status !== status).map((feed) => feed.id);
  if (turned.length === 0) return ok(feeds.map((feed) => ({ name: feed.name, status })));
  const pause =
    change.status === 'paused'
      ? { paused_by: change.member, paused_at: new Date(), pause_reason: change.reason }
      : { paused_by: null, paused_at: null, pause_reason: null };
  await open
    .updateTable('feeds')
    .set({ status, ...pause })
    .where('id', 'in', turned)
    .execute();
  if (status === 'active')
    await open
      .updateTable('cursors')
      .set({ due_at: sql<Date>`now()` })
      .where('feed_id', 'in', turned)
      .execute();
  await recordAudit(open, {
    actor: change.member,
    action: status === 'paused' ? 'feed.paused' : 'feed.resumed',
    target: `${target.project}/${target.mount}`,
    detail: change.status === 'paused' && change.reason !== null ? { reason: change.reason } : {},
  });
  return ok(feeds.map((feed) => ({ name: feed.name, status })));
}

/**
 * Picks the feed a card request goes to: the oldest active feed of the named mount, or of the project's only mount when none is named.
 * @param open The transaction.
 * @param ask The project and the mount, if named.
 * @returns The feed's id, or error_feed_not_found, error_feed_ambiguous or error_feed_paused.
 */
async function requestFeed(
  open: DatabaseTransaction,
  ask: CardAsk,
): Promise<Result<string, Problem>> {
  const feeds = await open
    .selectFrom('feeds')
    .select(['id', 'extension', 'status'])
    .where('project_id', '=', ask.projectId)
    .where('archived_at', 'is', null)
    .orderBy('created_at')
    .execute();
  const mounts = [...new Set(feeds.map((feed) => feed.extension))];
  const mount = ask.mount ?? (mounts.length === 1 ? mounts[0] : undefined);
  const project = ask.project;
  if (mount === undefined && mounts.length > 1)
    return err(problem(errors, 'error_feed_ambiguous', { project, mounts: mounts.join(', ') }));
  const named = feeds.filter((feed) => feed.extension === mount);
  const where = mount === undefined ? 'any mount' : `the ${mount} mount`;
  if (mount === undefined || named.length === 0)
    return err(problem(errors, 'error_feed_not_found', { project, mount: where }));
  const active = named.find((feed) => feed.status === 'active');
  return active === undefined
    ? err(problem(errors, 'error_feed_paused', { project, mount }))
    : ok(active.id);
}

/**
 * Asks a worker for a run of one card, through the feeder that reads it; a repeat of an ask still open gets the same request.
 * @param open The transaction.
 * @param ask The project, the mount, the card and who asks.
 * @returns The request's id, or why the card has no feed to come from.
 */
export async function requestCard(
  open: DatabaseTransaction,
  ask: CardAsk,
): Promise<Result<string, Problem>> {
  const feed = await requestFeed(open, ask);
  if (!feed.ok) return feed;
  const inserted = await open
    .insertInto('card_requests')
    .values({ feed_id: feed.value, reference: ask.reference, requested_by: ask.member })
    .onConflict((conflict) =>
      conflict.columns(['feed_id', 'reference']).where('settled_at', 'is', null).doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
  if (inserted !== undefined) return ok(inserted.id);
  const pending = await open
    .selectFrom('card_requests')
    .select('id')
    .where('feed_id', '=', feed.value)
    .where('reference', '=', ask.reference)
    .where('settled_at', 'is', null)
    .executeTakeFirstOrThrow();
  return ok(pending.id);
}

/**
 * Reads what came of a card request.
 * @param database The typed database.
 * @param request The request's id.
 * @returns The outcome, all null while it waits, undefined when there is no such request, or the database failure.
 */
export async function cardOutcome(
  database: Database,
  request: string,
): Promise<Result<CardOutcome | undefined, Problem>> {
  const row = await read(database, (reader) =>
    reader
      .selectFrom('card_requests')
      .select(['run_id', 'started', 'failure'])
      .where('id', '=', request)
      .executeTakeFirst(),
  );
  if (!row.ok) return row;
  if (row.value === undefined) return ok(undefined);
  const parsed = parseRow(outcomeRow, 'card_requests', request, row.value);
  if (!parsed.ok) return parsed;
  const { run_id, started, failure } = parsed.value;
  return ok({ runId: run_id, started, failure });
}

/**
 * Claims the card request due longest, of a feed whose feeder and workflow this worker serves, and pushes its due time past the fetch, so one worker serves it at a time.
 * @param open The claim's transaction.
 * @param options The feeders and workflows this worker serves, and the fetch timeout.
 * @returns The request with its feed, or undefined when none is due.
 */
async function claimRequest(
  open: DatabaseTransaction,
  options: PollOptions,
): Promise<{ readonly id: string } | undefined> {
  const extensions = [...options.feeders.keys()];
  const workflows = options.workflows.map((workflow) => workflow.name);
  const claimed = await sql<{ readonly id: string }>`
    UPDATE card_requests r SET due_at = now() + make_interval(secs => ${options.timeoutSeconds * 2})
    FROM feeds f, projects p, (
      SELECT q.id FROM card_requests q
      JOIN feeds e ON e.id = q.feed_id
      JOIN projects j ON j.id = e.project_id
      WHERE q.settled_at IS NULL AND q.due_at <= now() AND e.archived_at IS NULL AND j.archived_at IS NULL
        AND e.extension = ANY(${extensions}::text[]) AND e.settings->>'workflow' = ANY(${workflows}::text[])
      ORDER BY q.due_at, q.id
      LIMIT 1
      FOR UPDATE OF q SKIP LOCKED
    ) next
    WHERE r.id = next.id AND f.id = r.feed_id AND p.id = f.project_id
    RETURNING r.id, r.reference, r.feed_id, f.project_id, f.extension, f.name, f.settings, f.status, p.slug, r.requested_by`.execute(
    open,
  );
  return claimed.rows[0];
}

/**
 * Settles a card request once: the run it started or found, or why none started.
 * @param open The transaction.
 * @param request The request's id.
 * @param outcome The run and whether it started now, or the problem.
 * @returns Once settled; a request another worker settled first is left as it is.
 */
async function settle(
  open: DatabaseTransaction,
  request: string,
  outcome: Result<{ readonly runId: RunId; readonly started: boolean }, Problem>,
): Promise<void> {
  const failure = outcome.ok
    ? null
    : {
        code: outcome.error.code,
        kind: outcome.error.kind,
        message: outcome.error.message,
        fix: outcome.error.fix,
      };
  await open
    .updateTable('card_requests')
    .set({
      run_id: outcome.ok ? outcome.value.runId : null,
      started: outcome.ok ? outcome.value.started : null,
      failure: failure === null ? null : jsonb(failure),
      settled_at: sql<Date>`now()`,
    })
    .where('id', '=', request)
    .where('settled_at', 'is', null)
    .execute();
}

/**
 * Reads one card through its feeder under the poll's timeout; a feeder that ignores the signal still ends the wait.
 * @param read The feeder's card read.
 * @param request The claimed request, whose mount and card a timeout names.
 * @param options The timeout and the stop signal.
 * @returns The card, undefined when the feeder found none, the feeder's failure, or error_card_unanswered.
 */
async function fetchCard(
  read: NonNullable<Feeder['item']>,
  request: ClaimedRequest,
  options: PollOptions,
): Promise<Result<FeedItem | undefined, Problem>> {
  const signal = AbortSignal.any([
    options.signal,
    AbortSignal.timeout(options.timeoutSeconds * 1000),
  ]);
  const unanswered = problem(errors, 'error_card_unanswered', {
    mount: request.extension,
    card: request.reference.slice(0, 300),
  });
  const stopped = new Promise<Result<FeedItem | undefined, Problem>>((resolve) => {
    signal.addEventListener('abort', () => resolve(err(unanswered)), { once: true });
  });
  return Promise.race([read(request.reference, signal), stopped]);
}

/**
 * Reads, before the request's transaction, the card a card that answers requests names on its feed's tracker, as a poll reads it.
 * @param feed The feed the card comes from.
 * @param card The card, if one was found.
 * @param options The card names, the timeout and the stop signal.
 * @returns What the card names, by tracker, undefined when nothing reads names.
 */
async function cardNames(
  feed: CardFeed,
  card: FeedItem | undefined,
  options: PollOptions,
): Promise<Names | undefined> {
  const { tracker } = feed.settings;
  const requests =
    card === undefined ? [] : [cleanedOf(card)].filter((item) => item.request !== undefined);
  const trackers = tracker === 'none' || tracker === feed.extension ? [] : [tracker];
  return namesOf(requests, readersOf(options), trackers);
}

/**
 * Serves one claimed card request: a paused feed, a feeder that cannot read one card, a card it cannot find and a failed read settle it with why; a found card starts its run the way a poll does, on behalf of the member who asked.
 * shortcut: a read that fails for a moment, such as a rate limit, settles the request with that failure, and the person asks again; retry temporary failures here if asks often meet them.
 * @param database The typed database.
 * @param request The claimed request and its feed.
 * @param options The feeders, workflows and run defaults.
 * @returns started when it began a run, found when the card had one, failed when it settled with why, or the database failure.
 */
async function serveRequest(
  database: Database,
  request: ClaimedRequest,
  options: PollOptions,
): Promise<Result<'started' | 'found' | 'failed', DatabaseFailure>> {
  const mounted = options.feeders.get(request.extension);
  if (mounted === undefined)
    throw new Error(
      `card request ${request.id} was claimed for a feeder this worker does not serve`,
    );
  const where = { mount: request.extension, project: request.slug };
  const read = mounted.feeder.item;
  const fetched =
    request.status === 'paused'
      ? err(problem(errors, 'error_feed_paused', where))
      : read === undefined
        ? err(problem(errors, 'error_card_unsupported', where))
        : await fetchCard(read, request, options);
  const feed: CardFeed = { ...request, kind: mounted.kind };
  const names = await cardNames(feed, fetched.ok ? fetched.value : undefined, options);
  return transaction(database, async (open) => {
    const card = fetched.ok ? fetched.value : undefined;
    const missing = problem(errors, 'error_card_not_found', {
      mount: request.extension,
      card: request.reference.slice(0, 300),
    });
    const outcome = !fetched.ok
      ? fetched
      : card === undefined
        ? err(missing)
        : await startCard(open, feed, card, options, request.requested_by, names);
    await settle(open, request.id, outcome);
    return ok(!outcome.ok ? 'failed' : outcome.value.started ? 'started' : 'found');
  });
}

/**
 * Serves the card requests that are due, a few a pass: each card is read through its feed's feeder and its run starts the way a poll starts one, with the same trigger key, so a later poll of the card starts no second run.
 * @param database The typed database.
 * @param options The feeders, workflows, trust rules, run defaults and bounds of the poll.
 * @returns How many requests it served, started and failed, or the database failure.
 */
export async function serveCards(
  database: Database,
  options: PollOptions,
): Promise<Result<CardTally, DatabaseFailure>> {
  const tally = { checked: 0, started: 0, failed: 0 };
  while (tally.checked < passLimit && !options.signal.aborted) {
    const claimed = await transaction(database, async (open) =>
      ok(await claimRequest(open, options)),
    );
    if (!claimed.ok) return claimed;
    if (claimed.value === undefined) break;
    const id = claimed.value.id;
    const row = parseRow(claimedRequest, 'card_requests', id, claimed.value);
    const served = row.ok
      ? await serveRequest(database, row.value, options)
      : await transaction(database, async (open) => {
          await settle(open, id, row);
          return ok('failed' as const);
        });
    if (!served.ok) return served;
    tally.checked += 1;
    tally.started += served.value === 'started' ? 1 : 0;
    tally.failed += served.value === 'failed' ? 1 : 0;
  }
  return ok(tally);
}
