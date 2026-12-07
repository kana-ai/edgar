import type { OutputOf } from '@edgar/contracts';
import {
  err,
  fromPromise,
  ok,
  problem,
  projectId,
  type Problem,
  type ProjectId,
  type Result,
  type Tracker,
} from '@edgar/core';
import { read, transaction, type Database } from '@edgar/database';
import { cardOutcome, requestCard, retextCards, switchFeeds } from '@edgar/engine';
import { setTimeout as sleep } from 'node:timers/promises';
import { errors } from '../error';
import type { Handler, HandlerContext, Handlers } from '../http/pipeline';
import { memberOf } from './pause';
import { canSee } from './projects';

/** What the feed handlers need: the database. */
export interface FeedsDependencies {
  readonly database: Database;
}

/** What refreshing filed cards' text needs: the database, the trackers built by mount id, and the credential values every text sent to a tracker is redacted of, the same the filing lane redacts. */
export interface RetextDependencies {
  readonly database: Database;
  readonly trackers: ReadonlyMap<string, Pick<Tracker, 'retext'>>;
  readonly outwardSecrets: readonly string[];
}

/** How long one refresh of filed cards' text may take before it answers, under the server's ten-second idle timeout; it starts no card whose calls could pass it. */
const retextBudgetMilliseconds = 9_500;

/** How long a card ask waits for a worker to read the card, under the server's idle timeout. */
const cardWaitMilliseconds = 8_000;

/** How often a card ask looks whether a worker read the card. */
const cardLookMilliseconds = 250;

/**
 * Finds a project that is not archived and that the member may see, by its slug.
 * @param database The typed database.
 * @param context Who asks.
 * @param slug The project's slug.
 * @returns The project's id, `error_project_not_found`, or the database failure.
 */
async function liveProject(
  database: Database,
  context: HandlerContext,
  slug: string,
): Promise<Result<ProjectId, Problem>> {
  const missing = err(problem(errors, 'error_project_not_found', { project: slug }));
  if (!canSee(context.scope, slug)) return missing;
  const row = await read(database, (reader) =>
    reader
      .selectFrom('projects')
      .select('id')
      .where('slug', '=', slug)
      .where('archived_at', 'is', null)
      .executeTakeFirst(),
  );
  if (!row.ok) return row;
  return row.value === undefined ? missing : ok(projectId.parse(row.value.id));
}

/**
 * Builds the handler that pauses the feeders of a project's mount: they are not polled, and each keeps its place, with who paused them, when and why.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createFeedsPause(dependencies: FeedsDependencies): Handler<'feedsPause'> {
  return async (input, context) => {
    const found = await liveProject(dependencies.database, context, input.projectId);
    if (!found.ok) return found;
    const target = { projectId: found.value, project: input.projectId, mount: input.mountId };
    const change = {
      status: 'paused',
      member: memberOf(context.scope),
      reason: input.reason ?? null,
    } as const;
    const switched = await transaction(dependencies.database, (open) =>
      switchFeeds(open, target, change),
    );
    return switched.ok
      ? ok({ project: input.projectId, mount: input.mountId, feeds: [...switched.value] })
      : switched;
  };
}

/**
 * Builds the handler that resumes the feeders of a project's mount: they are polled again at once, from where they stopped.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createFeedsResume(dependencies: FeedsDependencies): Handler<'feedsResume'> {
  return async (input, context) => {
    const found = await liveProject(dependencies.database, context, input.projectId);
    if (!found.ok) return found;
    const target = { projectId: found.value, project: input.projectId, mount: input.mountId };
    const change = { status: 'active', member: memberOf(context.scope) } as const;
    const switched = await transaction(dependencies.database, (open) =>
      switchFeeds(open, target, change),
    );
    return switched.ok
      ? ok({ project: input.projectId, mount: input.mountId, feeds: [...switched.value] })
      : switched;
  };
}

/**
 * Waits a few seconds for a worker to read the card of a request: the run it started or found, why none started, or the request alone when no worker has read it yet.
 * @param database The typed database.
 * @param request The request's id.
 * @param signal Stops the wait when the caller goes.
 * @returns The route's answer, or why no run started.
 */
async function outcomeOf(
  database: Database,
  request: string,
  signal: AbortSignal,
): Promise<Result<OutputOf<'cardsRun'>, Problem>> {
  const deadline = Date.now() + cardWaitMilliseconds;
  for (;;) {
    const outcome = await cardOutcome(database, request);
    if (!outcome.ok) return outcome;
    const found = outcome.value;
    if (found?.failure != null) return err(found.failure);
    const answer = { request, runId: found?.runId ?? null, started: found?.started ?? null };
    if (answer.runId !== null || found === undefined || signal.aborted || Date.now() >= deadline)
      return ok(answer);
    await fromPromise(
      () => sleep(cardLookMilliseconds, undefined, { signal }),
      () => undefined,
    );
  }
}

/**
 * Builds the handler that starts a run for one card the way a poll does: a worker reads the card through the project's feeder for that mount, and its run takes the trigger key a poll makes, so a card with a run already answers with that run.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createCardsRun(dependencies: FeedsDependencies): Handler<'cardsRun'> {
  return async (input, context) => {
    const { database } = dependencies;
    const found = await liveProject(database, context, input.projectId);
    if (!found.ok) return found;
    const asked = await transaction(database, (open) =>
      requestCard(open, {
        projectId: found.value,
        project: input.projectId,
        mount: input.mount,
        reference: input.cardId,
        member: memberOf(context.scope),
      }),
    );
    return asked.ok ? outcomeOf(database, asked.value, context.signal) : asked;
  };
}

/**
 * Builds the handler that gives the open cards Edgar filed the full text a new filing carries, or on a dry run lists what would change; it starts no run and sends no message, and answers within a few seconds, naming the card the next call goes on after when cards are left.
 * @param dependencies The database, the trackers and the credential values to redact.
 * @returns The handler.
 */
function createCardsRetext(dependencies: RetextDependencies): Handler<'cardsRetext'> {
  return async (input, context) => {
    const dryRun = input.dryRun ?? false;
    const done = await retextCards(dependencies.database, {
      trackers: dependencies.trackers,
      keys: input.key,
      after: input.after,
      dryRun,
      actor: memberOf(context.scope),
      outwardSecrets: dependencies.outwardSecrets,
      budgetMilliseconds: retextBudgetMilliseconds,
      signal: context.signal,
    });
    return done.ok ? ok({ dryRun, ...done.value, cards: [...done.value.cards] }) : done;
  };
}

/**
 * Builds the handlers that pause and resume feeders, start a run for one card, and refresh filed cards' text.
 * @param dependencies The database, the trackers and the credential values to redact.
 * @returns Those handlers, by route.
 */
export function cardHandlers(
  dependencies: RetextDependencies,
): Pick<Handlers, 'feedsPause' | 'feedsResume' | 'cardsRun' | 'cardsRetext'> {
  return {
    feedsPause: createFeedsPause(dependencies),
    feedsResume: createFeedsResume(dependencies),
    cardsRun: createCardsRun(dependencies),
    cardsRetext: createCardsRetext(dependencies),
  };
}
