import {
  err,
  feedPosition,
  fromThrowing,
  ok,
  problem,
  type FeedPosition,
  type Feeder,
  type Placement,
  type PollPage,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer, notSent, type Call } from '../client/mapping';
import type { Session } from '../client/token';
import { errors } from '../error';
import { closedItem, Issue, meets, openItem, type Severity } from './item';

/** What the Aikido feeder is built from: its session, the web address of the account's region, the clock, and, when the mount sets them, how places route, the least severity kept and the most new groups raised in one poll. */
export interface AikidoFeedContext {
  readonly session: Session;
  readonly app: string;
  readonly now: () => number;
  readonly placement?: Placement;
  readonly minSeverity?: Severity;
  readonly maxPerPoll?: number | undefined;
}

/** The issues asked for in one page of the export. */
export const pageSize = 500;

/** The most pages one poll reads. */
const pageLimit = 4;

/** The most open issue groups the position remembers, so it stays within 2048 characters. */
const trackedLimit = 150;

const exportPath = '/api/public/v1/issues/export';

const Position = z.strictObject({
  open: z.array(z.int().min(1).max(2_147_483_647)).max(trackedLimit),
});

type Position = z.output<typeof Position>;

const Listed = z.array(z.unknown()).max(pageSize);

const call: Call = { operation: 'issues.export', target: undefined };

/** What the reads of one poll gave: the open issues that parsed, and whether they are every open issue. */
interface Open {
  readonly issues: readonly Issue[];
  readonly whole: boolean;
}

/**
 * Parses a saved position: the open issue groups the last poll saw.
 * @param position The saved position; null starts with none.
 * @returns The position, or `error_aikido_position_invalid`, never sent.
 */
function readPosition(position: FeedPosition | null): Result<Position, ProviderError> {
  if (position === null) return ok({ open: [] });
  const json = fromThrowing(
    (): unknown => JSON.parse(position),
    () => undefined,
  );
  const parsed = Position.safeParse(json.ok ? json.value : undefined);
  if (parsed.success) return ok(parsed.data);
  return err(notSent(problem(errors, 'error_aikido_position_invalid'), call, parsed.error.issues));
}

/**
 * Reads every open issue, page by page, up to the page bound; an issue that does not parse or a bound reached makes the read partial.
 * @param context The session.
 * @param signal Cancels the calls.
 * @returns The open issues, or the classified failure.
 */
async function readOpen(
  context: AikidoFeedContext,
  signal: AbortSignal,
): Promise<Result<Open, ProviderError>> {
  const issues: Issue[] = [];
  let whole = true;
  for (let page = 0; page < pageLimit; page += 1) {
    const query = new URLSearchParams({
      format: 'json',
      filter_status: 'open',
      per_page: String(pageSize),
      page: String(page),
    });
    const answer = await context.session.get(
      { ...call, target: `page ${page}` },
      exportPath,
      query,
      signal,
    );
    if (!answer.ok) return answer;
    const listed = Listed.safeParse(answer.value.json);
    if (!listed.success) return err(badAnswer(call, listed.error.issues));
    const parsed = listed.data.map((issue) => Issue.safeParse(issue));
    const read = parsed.flatMap((issue) => (issue.success ? [issue.data] : []));
    issues.push(...read);
    if (read.length < parsed.length) whole = false;
    if (listed.data.length < pageSize) return ok({ issues, whole });
  }
  return ok({ issues, whole: false });
}

/**
 * Groups issues by their issue group, as Aikido groups them.
 * @param issues The issues.
 * @returns The issues of each group, by group id.
 */
function groupsOf(issues: readonly Issue[]): ReadonlyMap<number, readonly Issue[]> {
  const groups = new Map<number, Issue[]>();
  for (const issue of issues)
    groups.set(issue.group_id, [...(groups.get(issue.group_id) ?? []), issue]);
  return groups;
}

/**
 * Picks the groups this poll raises: every group the last poll saw open, then the new groups, worst first, up to the cap; the rest wait for a later poll.
 * @param groups The open groups.
 * @param known The groups the last poll saw open.
 * @param cap The most new groups raised, or undefined for every one.
 * @returns The groups raised.
 */
function raisedOf(
  groups: ReadonlyMap<number, readonly Issue[]>,
  known: readonly number[],
  cap: number | undefined,
): ReadonlyMap<number, readonly Issue[]> {
  const worst = (issues: readonly Issue[]) =>
    Math.max(...issues.map((issue) => issue.severity_score));
  const seen = new Set(known);
  const old = [...groups].filter(([id]) => seen.has(id));
  const fresh = [...groups]
    .filter(([id]) => !seen.has(id))
    .toSorted(([, left], [, right]) => worst(right) - worst(left));
  return new Map([...old, ...fresh.slice(0, cap ?? fresh.length)]);
}

/**
 * Reads the open issues at or above the severity floor, makes one work item per open issue group, up to the cap of new groups, and archives each group the last poll saw open that is open no more; a partial read archives nothing.
 * shortcut: the position remembers at most 150 open groups, so a group past that bound is not archived when it closes; keep the archive set in mount state when accounts hold more.
 * @param context The session, the web address and the clock.
 * @param position Where the last poll ended.
 * @param signal Cancels the calls.
 * @returns The page, always complete, or the classified failure.
 */
async function pollOpen(
  context: AikidoFeedContext,
  position: FeedPosition | null,
  signal: AbortSignal,
): Promise<Result<PollPage, ProviderError>> {
  const at = readPosition(position);
  if (!at.ok) return at;
  const read = await readOpen(context, signal);
  if (!read.ok) return read;
  const { whole } = read.value;
  const floor = context.minSeverity ?? 'low';
  const groups = groupsOf(read.value.issues.filter((issue) => meets(issue, floor)));
  const gone = whole ? at.value.open.filter((id) => !groups.has(id)) : [];
  const raised = raisedOf(groups, at.value.open, context.maxPerPoll);
  const seen = new Date(context.now()).toISOString();
  const placement = context.placement ?? { places: {} };
  const items = [
    ...[...raised].map(([id, issues]) => openItem(id, issues, context.app, placement)),
    ...gone.map((id) => closedItem(id, seen, context.app)),
  ];
  const kept = whole ? [] : at.value.open;
  const open = [...new Set([...kept, ...raised.keys()])].slice(0, trackedLimit);
  return ok({ items, next: feedPosition.parse(JSON.stringify({ open })), complete: true });
}

/**
 * Builds the Aikido feeder: each poll reads the open issues, one machine-written work item per issue group, and archives the groups that closed.
 * @param context The session, the web address, the clock and the mount's routing, floor and cap.
 * @returns The feeder.
 */
export function aikidoFeeder(context: AikidoFeedContext): Feeder {
  return { machine: true, poll: (position, signal) => pollOpen(context, position, signal) };
}
