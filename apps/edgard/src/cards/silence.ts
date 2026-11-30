import type { AnswerPorts, SilenceRequest } from '@edgar/extension-workflows';
import { upstreamId, type UpstreamId } from '@edgar/core';
import { enqueueSilence, type LocalContext } from '@edgar/engine';
import { sql } from 'kysely';
import { z } from 'zod';

/** The mount a chat message from the web app names, which is never a scanner. */
const chatMount = 'ui';

/** The part of a run's settings that names the feed it came from. */
const RunFeed = z.object({ feed: z.string().min(1) });

/** The part of a run's input that holds the stable keys of the findings its item holds. */
const RunFindings = z.object({
  item: z.object({ findings: z.array(z.string().min(1).max(500)).max(100) }),
});

/** Where a finding came from: the mount, its upstream id, and the stable keys of the findings it holds, from the run it started. */
interface Source {
  readonly mount: string;
  readonly upstreamId: UpstreamId;
  readonly findings: readonly string[];
}

/**
 * Reads the stable keys of the findings a run's item holds.
 * @param input The run's input.
 * @returns The keys, none when the item names none.
 */
function findingsOf(input: unknown): readonly string[] {
  const parsed = RunFindings.safeParse(input);
  return parsed.success ? parsed.data.item.findings : [];
}

/**
 * Reads the findings of the newest run a card started from a mount in a project.
 * @param context The asking step's context.
 * @param mount The mount.
 * @param ticket The card's upstream id.
 * @returns The keys, none when no such run names any.
 */
async function cardFindings(
  context: LocalContext,
  mount: string,
  ticket: UpstreamId,
): Promise<readonly string[]> {
  const run = await context.transaction
    .selectFrom('runs as card')
    .innerJoin('runs as asking', 'asking.project_id', 'card.project_id')
    .innerJoin('feeds', (join) =>
      join
        .onRef('feeds.project_id', '=', 'card.project_id')
        .on((on) => on(sql`feeds.name`, '=', sql`card.settings->>'feed'`)),
    )
    .select('card.input')
    .where('asking.id', '=', context.runId)
    .where('card.ticket', '=', ticket)
    .where('feeds.extension', '=', mount)
    .orderBy('card.created_at', 'desc')
    .executeTakeFirst();
  return findingsOf(run?.input);
}

/**
 * Finds the item a request to close a finding is about: the item of the run it names, read in this project from that run's ticket and the mount of its feed, or else the card the comment was made on; with it, the stable keys of the findings it holds, from the run that names them.
 * @param context The asking step's context, whose transaction the reads join.
 * @param request The request.
 * @returns The item, or undefined when the request names no run of this project with a feed and was made in a chat.
 */
async function sourceOf(
  context: LocalContext,
  request: SilenceRequest,
): Promise<Source | undefined> {
  const { about, item } = request;
  if (about === undefined)
    return item.mount === chatMount
      ? undefined
      : {
          mount: item.mount,
          upstreamId: item.upstreamId,
          findings: await cardFindings(context, item.mount, item.upstreamId),
        };
  const run = await context.transaction
    .selectFrom('runs as named')
    .innerJoin('runs as asking', 'asking.project_id', 'named.project_id')
    .select(['named.ticket', 'named.settings', 'named.project_id', 'named.input'])
    .where('named.id', '=', about)
    .where('asking.id', '=', context.runId)
    .executeTakeFirst();
  const settings = RunFeed.safeParse(run?.settings);
  const ticket = upstreamId.safeParse(run?.ticket);
  if (run === undefined || !settings.success || !ticket.success) return undefined;
  const feed = await context.transaction
    .selectFrom('feeds')
    .select('extension')
    .where('project_id', '=', run.project_id)
    .where('name', '=', settings.data.feed)
    .orderBy('created_at', 'desc')
    .executeTakeFirst();
  if (feed === undefined) return undefined;
  return { mount: feed.extension, upstreamId: ticket.data, findings: findingsOf(run.input) };
}

/**
 * Builds the port that owes closing a finding in its scanner in the step's own transaction, once per request key, and only for an item from a mount whose feeder can close findings; the close carries the stable keys of what the item holds, so the decision is kept for newer records once it is delivered.
 * @param mounts The mounts whose feeder can close findings: those that set upstream = true.
 * @returns The port.
 */
export function silenceOf(mounts: ReadonlySet<string>): AnswerPorts['silence'] {
  return async (context, request) => {
    const source = await sourceOf(context, request);
    if (source === undefined || !mounts.has(source.mount)) return false;
    await enqueueSilence(context.transaction, {
      runId: context.runId,
      dedupeKey: request.key,
      mount: source.mount,
      silence: {
        upstreamId: source.upstreamId,
        note: request.note,
        reason: request.reason,
        decidedAt: request.at.toISOString(),
      },
      findings: source.findings,
    });
    return true;
  };
}
