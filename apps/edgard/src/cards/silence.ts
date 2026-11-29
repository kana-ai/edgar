import type { AnswerPorts, SilenceRequest } from '@edgar/agents';
import { upstreamId, type UpstreamId } from '@edgar/core';
import { enqueueSilence, type LocalContext } from '@edgar/engine';
import { z } from 'zod';

/** The mount a chat message from the web app names, which is never a scanner. */
const chatMount = 'ui';

/** The part of a run's settings that names the feed it came from. */
const RunFeed = z.object({ feed: z.string().min(1) });

/** Where a finding came from: the mount and its upstream id. */
interface Source {
  readonly mount: string;
  readonly upstreamId: UpstreamId;
}

/**
 * Finds the item a request to close a finding is about: the item of the run it names, read in this project from that run's ticket and the mount of its feed, or else the card the comment was made on.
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
      : { mount: item.mount, upstreamId: item.upstreamId };
  const run = await context.transaction
    .selectFrom('runs as named')
    .innerJoin('runs as asking', 'asking.project_id', 'named.project_id')
    .select(['named.ticket', 'named.settings', 'named.project_id'])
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
  return feed === undefined ? undefined : { mount: feed.extension, upstreamId: ticket.data };
}

/**
 * Builds the port that owes closing a finding in its scanner in the step's own transaction, once per request key, and only for an item from a mount whose feeder can close findings.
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
    });
    return true;
  };
}
