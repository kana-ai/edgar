import {
  err,
  feedPosition,
  ok,
  savedPosition,
  type FeedPosition,
  type Feeder,
  type Placement,
  type PollPage,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer, type Call } from '../client/mapping';
import type { Session } from '../client/token';
import {
  closedItem,
  Issue,
  meets,
  openItems,
  placelessDefault,
  raisable,
  type Severity,
} from './item';
import { ignoreFinding } from './silence';

/** What the Aikido feeder is built from: its session, the web address of the account's region, the clock, and, when the mount sets them, how places route, the least severity kept, the most new groups raised in one poll, the issue types raised without a place and whether a person's word ignores findings in Aikido. */
export interface AikidoFeedContext {
  readonly session: Session;
  readonly app: string;
  readonly now: () => number;
  readonly placement?: Placement;
  readonly minSeverity?: Severity;
  readonly maxPerPoll?: number | undefined;
  readonly placelessTypes?: readonly string[];
  readonly upstream?: boolean;
}

/** The issues asked for in one page of the export. */
export const pageSize = 500;

/** The most pages one poll reads. */
const pageLimit = 4;

/** The most open issue groups the position remembers by their plain id. */
const trackedLimit = 150;

/** The most items of split groups, <group>:<project>, the position remembers, so it stays well within 16 KiB. */
const splitLimit = 100;

const exportPath = '/api/public/v1/issues/export';

const Position = z.strictObject({
  open: z.array(z.int().min(1).max(2_147_483_647)).max(trackedLimit),
  split: z
    .array(
      z
        .string()
        .max(100)
        .regex(/^\d{1,10}:.+$/),
    )
    .max(splitLimit)
    .default([]),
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
 * The issue group of an item id, <group> or <group>:<project>.
 * @param id The item id.
 * @returns The group id.
 */
function groupOf(id: string): number {
  return Number(id.includes(':') ? id.slice(0, id.indexOf(':')) : id);
}

/**
 * Writes the position from the ids of the items still open: plain group ids in `open`, and <group>:<project> ids in `split`, left out when there are none.
 * @param ids The open item ids.
 * @returns The position.
 */
function positionOf(ids: readonly string[]): FeedPosition {
  const open = ids
    .filter((id) => !id.includes(':'))
    .map(Number)
    .slice(0, trackedLimit);
  const split = ids.filter((id) => id.includes(':')).slice(0, splitLimit);
  return feedPosition.parse(JSON.stringify(split.length === 0 ? { open } : { open, split }));
}

/**
 * Reads the open issues at or above the severity floor, makes the work items of each open issue group that names a place or is of a placeless type, one per project when its places name several, up to the cap of new groups, and closes each item the last poll made that this full read did not, so a gone group closes all its items and a project that left a group closes its own; a partial read closes nothing and keeps every id.
 * shortcut: the position remembers at most 150 plain groups and 100 split items, so an item past that bound is not archived when it closes; keep the archive set in mount state when accounts hold more.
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
  const at = savedPosition(Position, position, { open: [], split: [] });
  const read = await readOpen(context, signal);
  if (!read.ok) return read;
  const { whole } = read.value;
  const floor = context.minSeverity ?? 'low';
  const placeless = context.placelessTypes ?? placelessDefault;
  const groups = new Map(
    [...groupsOf(read.value.issues.filter((issue) => meets(issue, floor)))].filter(([, issues]) =>
      raisable(issues, placeless),
    ),
  );
  const split = new Set(at.split.map(groupOf));
  const raised = raisedOf(groups, [...new Set([...at.open, ...split])], context.maxPerPoll);
  const placement = context.placement ?? { places: {} };
  const opened = [...raised].flatMap(([id, issues]) =>
    openItems(id, issues, { app: context.app, placement, split: split.has(id) }),
  );
  const previous = [...at.open.map(String), ...at.split];
  const current = opened.map((item) => String(item.upstreamId));
  const made = new Set(current);
  const seen = new Date(context.now()).toISOString();
  const closed = whole ? previous.filter((id) => !made.has(id)) : [];
  const items = [...opened, ...closed.map((id) => closedItem(id, seen, context.app))];
  const next = positionOf(whole ? current : [...new Set([...previous, ...current])]);
  return ok({ items, next, complete: true });
}

/**
 * Builds the Aikido feeder: each poll reads the open issues, one machine-written work item per issue group, or per project of a group whose places name several, and archives the items that closed; with upstream set, a person's word ignores a finding in Aikido, and so does Edgar's own close of an issue it proved wrong or unused in the code, never a risk to accept.
 * @param context The session, the web address, the clock and the mount's routing, floor, cap and upstream option.
 * @returns The feeder.
 */
export function aikidoFeeder(context: AikidoFeedContext): Feeder {
  const poll: Feeder['poll'] = (position, signal) => pollOpen(context, position, signal);
  if (context.upstream !== true) return { machine: true, poll };
  return {
    machine: true,
    poll,
    silence: (silence, signal) => ignoreFinding(context, silence, signal),
    closesOnProof: ['inaccurate', 'unused'],
  };
}
