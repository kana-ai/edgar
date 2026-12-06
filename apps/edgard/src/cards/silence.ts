import type { AnswerPorts, CardPorts, SilenceRequest } from '@edgar/extension-workflows';
import { upstreamId, type SilenceReason, type UpstreamId } from '@edgar/core';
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

/** The part of a run's input that names the other findings its batch carries, with the stable keys each holds. */
const RunRiders = z.object({
  riders: z
    .array(
      z.object({
        upstreamId,
        findings: z.array(z.string().min(1).max(500)).max(100).optional(),
      }),
    )
    .max(19),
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
 * Reads the other findings a run's batch carries, each with the stable keys it holds.
 * @param input The run's input.
 * @returns The findings, none for a run of one finding or one stored before batches.
 */
function ridersOf(input: unknown): readonly Omit<Source, 'mount'>[] {
  const parsed = RunRiders.safeParse(input);
  if (!parsed.success) return [];
  return parsed.data.riders.map((rider) => ({
    upstreamId: rider.upstreamId,
    findings: rider.findings ?? [],
  }));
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
  return runSource(context, about);
}

/** The item a run came from, when the run started, which is when its item was read, and the other findings its batch carries. */
interface RunSource extends Source {
  readonly readAt: Date;
  readonly riders: readonly Omit<Source, 'mount'>[];
}

/**
 * Finds the item a run of the asking run's own project came from.
 * @param context The asking step's context, whose transaction the reads join.
 * @param id The run the item started, which may be the asking run.
 * @returns The item, or undefined when the run is not of this project or came from no feed.
 */
async function runSource(context: LocalContext, id: string): Promise<RunSource | undefined> {
  const run = await context.transaction
    .selectFrom('runs as named')
    .innerJoin('runs as asking', 'asking.project_id', 'named.project_id')
    .select([
      'named.ticket',
      'named.settings',
      'named.project_id',
      'named.input',
      'named.created_at',
    ])
    .where('named.id', '=', id)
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
  return {
    mount: feed.extension,
    upstreamId: ticket.data,
    findings: findingsOf(run.input),
    readAt: run.created_at,
    riders: ridersOf(run.input),
  };
}

/**
 * Owes closing one item in its scanner with a person's decision.
 * @param context The asking step's context, whose transaction the row joins.
 * @param dedupeKey The key that keeps the close once.
 * @param source The item.
 * @param decision The person's words, why and when.
 * @returns Once the row is stored.
 */
async function owed(
  context: LocalContext,
  dedupeKey: string,
  source: Source,
  decision: Pick<SilenceRequest, 'note' | 'reason' | 'at'>,
): Promise<void> {
  const { note, reason, at } = decision;
  await enqueueSilence(context.transaction, {
    runId: context.runId,
    dedupeKey,
    mount: source.mount,
    silence: { upstreamId: source.upstreamId, note, reason, decidedAt: at.toISOString() },
    findings: source.findings,
  });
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
    await owed(context, request.key, source, request);
    return true;
  };
}

/**
 * Builds the ports that offer and owe closing, in its scanner, the item a run came from and each other finding its batch carries, on the run's own mount, one close per item keyed by the run and the item, so a step run again owes each once, and each as it was when the run started, so what the scanner found since stays open. Edgar's own close is offered only for a reason the mount's scanner takes on proof; a close a person decided is owed on any mount that can close findings, for the reason they chose. A close may name the items it covers, so a batch closes only those.
 * @param mounts The mounts whose feeder can close findings: those that set upstream = true.
 * @param reasons For each of them, the reasons its scanner takes a close Edgar decides itself.
 * @returns The ports.
 */
export function closingOf(
  mounts: ReadonlySet<string>,
  reasons: ReadonlyMap<string, ReadonlySet<SilenceReason>>,
): Pick<CardPorts, 'closable' | 'close'> {
  const closableSource = async (context: LocalContext) => {
    const source = await runSource(context, context.runId);
    return source !== undefined && mounts.has(source.mount) ? source : undefined;
  };
  return {
    closable: async (context, reason) => {
      const source = await closableSource(context);
      return source !== undefined && (reasons.get(source.mount)?.has(reason) ?? false);
    },
    close: async (context, { only, ...decision }) => {
      const source = await closableSource(context);
      if (source === undefined) return false;
      const decided = { ...decision, at: source.readAt };
      const items = [source, ...source.riders].filter(
        (item) => only === undefined || only.includes(item.upstreamId),
      );
      for (const item of items) {
        const key = `silence:${context.runId}:${item.upstreamId}`;
        await owed(context, key, { ...item, mount: source.mount }, decided);
      }
      return true;
    },
  };
}
