import { createHash } from 'node:crypto';
import { ok, problem, type CallFailure, type Result } from '@edgar/core';
import { clipUnits, Jump, type LocalContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import { followingText, landedText } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import {
  changedFilesLimit,
  changedRangesLimit,
  holderLinkLimit,
  holdersLimit,
  holderTitleLimit,
  nearLimit,
  Planned,
  Reviewable,
  Vetted,
  type LandedPull,
  type ChangedLines,
  type Covering,
  type Halt,
  type Held,
  type HoldReason,
  type Holder,
  type NearChange,
  type OtherCard,
} from '../shared/state';
import { carried } from '../shared/reply';
import { Announcement } from './announce';
import { plannedFields } from './implement';
import { comment, halted, moved } from './tracker';

/** One changed range of a file: its first base line and how many base lines it replaces. */
type LineRange = ChangedLines['ranges'][number];

/**
 * Keeps the changed lines a round can store: a file with more ranges than the limit is kept whole, and only the first files up to the limit are kept.
 * shortcut: the files past the limit are left out, so a change of more files can still repeat lines of one left out; raise the limit once changes that large are common.
 * @param hunks The changed lines of each file, in the diff's order.
 * @returns The changed lines to store.
 */
export function bounded(hunks: readonly ChangedLines[]): ChangedLines[] {
  return hunks.slice(0, changedFilesLimit).map(({ path, ranges }) => ({
    path,
    ranges: ranges.length > changedRangesLimit ? [] : [...ranges],
  }));
}

/**
 * Whether two changed ranges of one file touch: they share a base line, one ends where the other starts, or both insert at one spot, as of the same base; two different entries added at the end of one list touch.
 * @param left One range.
 * @param right The other range.
 * @returns True when they touch.
 */
function touches(left: LineRange, right: LineRange): boolean {
  return left.start <= right.start + right.count && right.start <= left.start + left.count;
}

/** One changed range as a diff shows it: the line right before it, the lines it removes and adds, and the line right after it, empty at the start or end of the file. */
export interface RangeLines {
  readonly before: string;
  readonly removed: readonly string[];
  readonly added: readonly string[];
  readonly after: string;
}

/** A line with no letter or digit, such as a blank line, a brace or punctuation. */
const trivialLine = /^[\p{P}\p{S}\s]*$/u;

/**
 * Names a changed range by the first 16 hex characters of the sha256 of the line before it, the lines it removes and adds, and the line after it, so two ranges with the same name make the same change in the same place of the same text; a range of only blank, brace or punctuation lines gets no name, since such lines alone say nothing about the change.
 * @param range The range's lines.
 * @returns The name, empty for a range of only such lines.
 */
export function changeHash(range: RangeLines): string {
  if ([...range.removed, ...range.added].every((line) => trivialLine.test(line))) return '';
  const text = JSON.stringify([range.before, range.removed, range.added, range.after]);
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/**
 * Whether two ranges are the same change: the same count of base lines and the same named lines, as `changeHash` names them; a range with no name is never the same as another.
 * @param range One range.
 * @param their The other range.
 * @returns True when they are the same change.
 */
function equal(range: LineRange, their: LineRange): boolean {
  return range.added !== '' && their.count === range.count && their.added === range.added;
}

/**
 * Whether the other change holds every range of one file of the run's, all moved by one offset, since a commit above them moves them together; a file the run keeps whole, or one the other change does not touch, is never held.
 * @param file The run's file.
 * @param theirs The other change's same file, if it touches it.
 * @returns True when it holds the whole file's change.
 */
function contained(file: ChangedLines, theirs: ChangedLines | undefined): boolean {
  const [first] = file.ranges;
  if (first === undefined || theirs === undefined) return false;
  return theirs.ranges
    .filter((their) => equal(first, their))
    .some((anchor) =>
      file.ranges.every((range) =>
        theirs.ranges.some(
          (their) =>
            their.start - range.start === anchor.start - first.start && equal(range, their),
        ),
      ),
    );
}

/** How another change stands against the run's: the same change on every range the run changes, some of the same lines changed differently, a shared file whose changed lines cannot be read, or apart. */
export type Likeness = 'same' | 'different' | 'unknown' | 'apart';

/**
 * Tells how another change stands against the run's: the same only when it holds the run's whole change, every file as `contained` says; a shared file either side keeps whole, added or deleted whole or past the range limit, is unknown, never the same; ranges of a shared file that touch, as `touches` says, are different; any other change is apart.
 * @param own The run's changed lines.
 * @param other The other change's changed lines.
 * @returns How they stand.
 */
export function likeness(own: readonly ChangedLines[], other: readonly ChangedLines[]): Likeness {
  const theirsOf = (path: string) => other.find((file) => file.path === path);
  const shared = own.filter((file) => theirsOf(file.path) !== undefined);
  if (shared.length === 0) return 'apart';
  if (shared.some((file) => file.ranges.length === 0 || theirsOf(file.path)?.ranges.length === 0))
    return 'unknown';
  if (own.every((file) => contained(file, theirsOf(file.path)))) return 'same';
  const near = shared.some((file) =>
    file.ranges.some((range) => theirsOf(file.path)?.ranges.some((their) => touches(range, their))),
  );
  return near ? 'different' : 'apart';
}

/** How long a run waits between checks of the open runs that change some of its lines differently, in seconds. */
export const overlapCheckSeconds = 30 * 60;

/** How long a run waits in all for those runs before it goes on anyway, in seconds. */
const overlapWaitSeconds = 3 * 24 * 3600;

/** A state either check for another change that already makes the run's change reads: before the first review round, or before the claim. */
export type Checked = z.infer<typeof Reviewable> | z.infer<typeof Vetted>;

/** Where either check sends a run another change covers: its end as covered, or a fresh checkout of the new base. */
type Covered = Jump<'ended', z.infer<typeof Halt>> | Jump<'slot', z.infer<typeof Planned>>;

/** An open change that already makes the run's change: its title, its card's key and link when it may be shown, and its pull request once one is open. */
interface FollowedChange {
  readonly title: string;
  readonly key?: string | undefined;
  readonly url?: string | undefined;
  readonly pull?: string | undefined;
}

/** The open change a run follows instead of opening a second pull request. */
class Followed {
  readonly other: FollowedChange;

  /**
   * Keeps the change the run follows.
   * @param other The change.
   */
  constructor(other: FollowedChange) {
    this.other = other;
  }
}

/** Where the claim sends the run: the branch, the wait for other open runs, or where a covered run goes. */
type ClaimNext =
  | Covered
  | Jump<'branch', z.infer<typeof Vetted>>
  | Jump<'overlap-wait', z.infer<typeof Vetted>>;

/** Where the check before review sends the run: on to review, the wait for other open runs, or where a covered run goes. */
type EarlyNext =
  | Covered
  | Jump<'stage-review', z.infer<typeof Reviewable>>
  | Jump<'early-wait', z.infer<typeof Reviewable>>;

/**
 * Whether a team member asked on the card for a change closed without merging again: in an instruction written after it was closed that names it, by its link or its number.
 * @param input The run's input.
 * @param pull The closed pull request.
 * @returns True when they asked.
 */
function askedAgain(input: Checked['input'], pull: LandedPull): boolean {
  const { instruction, instructedAt } = input;
  if (instruction === undefined || instructedAt === undefined) return false;
  if (Date.parse(instructedAt) <= Date.parse(pull.closedAt)) return false;
  const number = pull.url.split('/').at(-1) ?? '';
  const named = new RegExp(`(?:^|[^\\w/])#${number}(?!\\d)`).test(instruction);
  return instruction.includes(pull.url) || (/^\d+$/.test(number) && named);
}

/**
 * Ends the run as covered when the check before the claim found a pull request that provably makes the same change: always for a merged one, whose card moves to testing as a merge moves it, and for one closed without merging unless a team member asked for it again, as `askedAgain` says, or it is the pull request the run followed, which leaves the change to the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The checked state.
 * @returns The jump that ends the run, or undefined when it goes on.
 */
async function landedEnd(
  ports: CardPorts,
  context: LocalContext,
  state: Checked,
): Promise<Jump<'ended', z.infer<typeof Halt>> | undefined> {
  const { landed } = state;
  if (landed === undefined) return undefined;
  if (landed.state === 'closed' && askedAgain(state.input, landed)) return undefined;
  const left = state.covering?.pull ?? state.followed;
  if (landed.state === 'closed' && landed.url === left) return undefined;
  const found = problem(errors, 'error_change_covered', { title: landed.title, pull: landed.url });
  const end = landed.state === 'merged' ? 'testing' : undefined;
  return halted(ports, context, state, landedText(landed), found, undefined, end);
}

/** When a run began to wait for other open runs that change some of its lines differently, and which they are. */
type Waiting = NonNullable<Checked['waiting']>;

/**
 * The wait for the open runs that change some of the run's lines differently, from when its first such wait began, which the pull request does not show; none when no open run does.
 * @param ports The ports.
 * @param waiting The wait so far, if any.
 * @param near The open runs that change some of its lines differently.
 * @returns The wait, or undefined.
 */
function waitOf(
  ports: CardPorts,
  waiting: Waiting | undefined,
  near: readonly z.infer<typeof NearChange>[],
): Waiting | undefined {
  if (near.length === 0) return undefined;
  return { since: waiting?.since ?? ports.now().toISOString(), near: [...near] };
}

/** How long a run spent in its overlap waits so far, when the wait it is coming back from began, and the wait for other runs before review or the claim, if any. */
interface Waited {
  readonly overlapWaited?: number;
  readonly overlapFrom?: string;
  readonly waiting?: Waiting;
}

/**
 * When the overlap wait a run is coming back from began: its own mark, or, for a run already waiting before review or the claim when its count was not kept yet, when that wait began.
 * @param state How long it waited so far.
 * @returns The time, or undefined when it is not coming back from a wait.
 */
function backFrom(state: Waited): string | undefined {
  if (state.overlapFrom !== undefined) return state.overlapFrom;
  const counted = state.overlapWaited !== undefined;
  return counted || state.waiting === undefined || state.waiting.near.length === 0
    ? undefined
    : state.waiting.since;
}

/**
 * Counts the seconds a run spent in its overlap waits, the one it is coming back from included, so time between waits, such as review or a person's approval, never counts; then says whether it waits again, under the 3 days its overlap waits share, with the fields its state keeps: the total, and when the new wait begins, absent once it goes on.
 * @param ports The ports.
 * @param state How long it waited so far.
 * @param held Whether something still holds it.
 * @returns Whether it waits, and the fields to keep.
 */
export function overlapBudget(
  ports: CardPorts,
  state: Waited,
  held: boolean,
): {
  readonly waits: boolean;
  readonly kept: { readonly overlapWaited?: number; readonly overlapFrom?: string };
} {
  const from = backFrom(state);
  const back = from === undefined ? 0 : ports.now().getTime() - Date.parse(from);
  const overlapWaited = (state.overlapWaited ?? 0) + Math.max(0, Math.round(back / 1000));
  const total = overlapWaited === 0 ? {} : { overlapWaited };
  if (!held || overlapWaited >= overlapWaitSeconds) return { waits: false, kept: total };
  return { waits: true, kept: { overlapWaited, overlapFrom: ports.now().toISOString() } };
}

/**
 * Cuts a holder's title and link to what the record keeps, never splitting a character.
 * @param holder The holder.
 * @returns The holder as the record keeps it.
 */
function clipped(holder: Holder): Holder {
  const { title, link, why } = holder;
  const kept = link === undefined ? {} : { link: clipUnits(link, holderLinkLimit) };
  return { title: clipUnits(title, holderTitleLimit), ...kept, why };
}

/**
 * What a wait on other work records for the run page: each run or pull request that holds the run, the first `holdersLimit` of them with their titles and links cut to what the record keeps, how many there were when that cut any, and when the wait checks again.
 * @param ports The ports, for the time.
 * @param seconds How long the wait lasts before it checks again.
 * @param by What holds the run.
 * @returns The record.
 */
export function heldOf(
  ports: Pick<CardPorts, 'now'>,
  seconds: number,
  by: readonly Holder[],
): z.infer<typeof Held> {
  const until = new Date(ports.now().getTime() + seconds * 1000).toISOString();
  const kept = by.slice(0, holdersLimit).map(clipped);
  return by.length > holdersLimit ? { until, by: kept, total: by.length } : { until, by: kept };
}

/**
 * Names an earlier run that holds a wait by its card, as the record keeps it: its title, its link, else its key, and why.
 * @param other The earlier run's card.
 * @param why Why it holds the run.
 * @returns The holder.
 */
export function runHolder(other: OtherCard, why: HoldReason): Holder {
  const link = other.url ?? other.key;
  return clipped({ title: other.title, ...(link === undefined ? {} : { link }), why });
}

/**
 * Whether a recorded holder is this earlier run's card, by the same name `runHolder` records: its link, else its key, else its title.
 * @param holder The recorded holder.
 * @param other The earlier run's card.
 * @returns True when it is.
 */
export function sameRun(holder: Holder, other: OtherCard): boolean {
  const named = runHolder(other, holder.why);
  return (named.link ?? named.title) === (holder.link ?? holder.title);
}

/**
 * Names the other changes that change some of the run's lines differently as what holds its wait: each by its title, and by its pull request's link once it has one.
 * @param ports The ports, for the time.
 * @param near Those changes.
 * @returns The record.
 */
function nearHeld(
  ports: CardPorts,
  near: readonly z.infer<typeof NearChange>[],
): z.infer<typeof Held> {
  const by = near.map(({ title, url }): Holder => ({
    title,
    ...(url === undefined ? {} : { link: url }),
    why: 'lines',
  }));
  return heldOf(ports, overlapCheckSeconds, by);
}

/**
 * Notes on the run's log, by its title, each run or pull request it waited for, once the run goes on after the wait with nothing left holding it, so the log names what let it go.
 * @param ports The ports.
 * @param context The step's context.
 * @param waited What held the run when it last waited.
 */
export function released(
  ports: CardPorts,
  context: LocalContext,
  waited: readonly { readonly title: string }[],
): void {
  for (const { title } of waited)
    ports.unheld(context, problem(errors, 'error_wait_released', { title }));
}

/**
 * Sends a run that no other change covers on: to the branch, with its claim, when no open run changes its lines differently or the run's overlap waits ran out, which keeps them for the pull request to name; otherwise to the wait, as `overlapBudget` counts it.
 * @param ports The ports.
 * @param state The vetted state.
 * @param near The open runs that change some of its lines differently.
 * @returns Where it goes.
 */
function onward(
  ports: CardPorts,
  state: z.infer<typeof Vetted>,
  near: readonly z.infer<typeof NearChange>[],
): ClaimNext {
  const { waiting, overlapWaited: _waited, overlapFrom: _from, ...rest } = state;
  const wait = waitOf(ports, waiting, near);
  const budget = overlapBudget(ports, state, wait !== undefined);
  const kept = { ...rest, ...budget.kept, ...(wait === undefined ? {} : { waiting: wait }) };
  if (budget.waits)
    return new Jump('overlap-wait', { ...kept, holding: nearHeld(ports, wait?.near ?? []) });
  return new Jump('branch', { ...kept, claimed: true as const });
}

/**
 * What both checks for another change share, in the step's own transaction: a pull request the read before found to make the same change ends the run as `landedEnd` says; a pull request the run waited for that merged with another change sends it back to a fresh checkout of the new base, once a run and never for a run pinned to a base commit; otherwise the change is compared with the other open runs, as `compared` says.
 * @param ports The ports.
 * @param context The step's context, whose transaction holds the claim lock.
 * @param state The checked state.
 * @param own The run's changed lines.
 * @returns Where a covered run goes, the open change it follows, or the open runs that change some of its lines differently.
 */
async function covering(
  ports: CardPorts,
  context: LocalContext,
  state: Checked,
  own: readonly ChangedLines[],
): Promise<Covered | Followed | readonly z.infer<typeof NearChange>[]> {
  const end = await landedEnd(ports, context, state);
  if (end !== undefined) return end;
  const { moved, overlapFrom: _from, ...rest } = state;
  if (moved !== undefined && state.rebased === undefined && state.input.base === null)
    return new Jump('slot', { ...plannedFields.parse(rest), replan: null, rebased: moved });
  return compared(ports, context, state, own);
}

/**
 * Follows the open change that already makes the run's change instead of opening a second pull request: says so on the card the first time, moves the card to review once that change has a pull request open and to working before, only when that changes, so a recheck writes nothing, and records what the wait follows and since when; the wait has no limit, since the run follows that change until it merges, closes or goes away.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment and the move join.
 * @param state The checked state, with what the run followed before, if anything.
 * @param found The change to follow.
 * @returns What the run follows and what its wait shows on the run page.
 */
async function follow(
  ports: CardPorts,
  context: LocalContext,
  state: Checked,
  found: Followed,
): Promise<{
  readonly covering: z.infer<typeof Covering>;
  readonly holding: z.infer<typeof Held>;
}> {
  const { title, url, pull } = found.other;
  if (state.covering === undefined)
    await comment(ports, context, state, 'covered', followingText(found.other));
  if (state.covering === undefined || state.covering.pull !== pull)
    await moved(ports, context, state, pull === undefined ? 'working' : Announcement.following());
  const since = state.covering?.since ?? ports.now().toISOString();
  const covering = {
    title: clipUnits(title, 1000),
    ...(pull === undefined ? {} : { pull }),
    since,
  };
  const link = pull ?? url;
  const holder: Holder = { title, ...(link === undefined ? {} : { link }), why: 'covers' };
  return { covering, holding: heldOf(ports, overlapCheckSeconds, [holder]) };
}

/**
 * Moves the card back to working once the run no longer follows another change, as when that change closed without merging or its run ended with none, so the run makes the change itself; a run that followed nothing moves nothing.
 * @param ports The ports.
 * @param context The step's context, whose transaction the move joins.
 * @param state The checked state.
 * @returns Nothing.
 */
async function unfollow(ports: CardPorts, context: LocalContext, state: Checked): Promise<void> {
  if (state.covering?.pull !== undefined) await moved(ports, context, state, 'working');
}

/**
 * Keeps the pull request a run followed once it goes on to make the change itself, so that pull request, closed without merging, never covers the run at a later check.
 * @param state The checked state.
 * @returns The pull request to keep, or nothing.
 */
function followedOf(state: Checked): { readonly followed?: string } {
  const followed = state.covering?.pull ?? state.followed;
  return followed === undefined ? {} : { followed };
}

/**
 * Claims the run's branch before anything is pushed, under the project's claim lock and in the step's own transaction. A pull request the check before found to make the same change ends the run declined as covered, as `landedEnd` says. Another open run that claimed or pushed the very same change on every range this run changes, or an open pull request of the run's repository that provably makes the same change, whoever opened it, is followed instead, as `follow` says: the run pushes nothing and checks again every 30 minutes with no limit, ends covered once that pull request merges, and makes the change itself once it closed without merging or the other run ended with none. When a pull request it waited for merged without making the same change, the run goes back to a fresh checkout of the new base, once, and makes there only what is left. An open run or open pull request that changes some of the same lines differently never covers it: the run waits silently and checks again every 30 minutes, within the 3 days its overlap waits share, then goes on and names it on its pull request. A shared file whose lines cannot be read covers nothing and is noted on the run's log. Any other change records the claim, so the run that claims first pushes. A run that comes back to the claim after it claimed, as after it parked, when other runs could not see its claim and one may have claimed the same lines, is checked again against the other open runs' claims like any other, so it never pushes over a claim made meanwhile; the pull requests merged or closed lately are not read again for it, as `landedChecked` says.
 * @param ports The ports.
 * @param context The step's context, whose transaction holds the lock and stores the claim.
 * @param state The vetted state.
 * @returns The jump to the branch with the claim, to the wait, to a fresh checkout, or to the end as covered.
 */
export async function claimed(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Vetted>,
): Promise<Result<ClaimNext, CallFailure>> {
  const found = await covering(ports, context, state, state.rounds.at(-1)?.hunks ?? []);
  if (found instanceof Jump) return ok(found);
  if (found instanceof Followed) {
    const { moved: _moved, pending: _pending, ...kept } = state;
    return ok(
      new Jump('overlap-wait', { ...kept, ...(await follow(ports, context, state, found)) }),
    );
  }
  if (found.length === 0) released(ports, context, state.waiting?.near ?? []);
  await unfollow(ports, context, state);
  const { moved: _moved, pending: _pending, covering: _covering, ...rest } = state;
  return ok(onward(ports, { ...rest, ...followedOf(state) }, found));
}

/**
 * Before the first review round, checks the change as the claim does, with the lines `early-landed` read from the checkout, and claims nothing: a covered run ends, or goes back to a fresh checkout, exactly as at the claim, so no review is paid for a change another already makes; an open run that changes some of the same lines differently makes the run wait silently, checked again every 30 minutes within the 3 days every overlap wait of the run shares, as `overlapBudget` counts them; any other run, a replay, and a run whose waits ran out go on to review with nothing of the check left on its state but when it began to wait and how long it waited, with no run named, so the check before the claim reads afresh, as after no wait.
 * @param ports The ports.
 * @param context The step's context, whose transaction holds the claim lock while it reads the claims.
 * @param state The reviewable state, with the lines `early-landed` read.
 * @returns The jump on to review, to the wait, to a fresh checkout, or to the end as covered.
 */
export async function earlyClaimed(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewable>,
): Promise<Result<EarlyNext, CallFailure>> {
  const {
    hunks,
    landed: _landed,
    touched: _touched,
    moved: _moved,
    pending: _pending,
    waiting,
    overlapFrom: _from,
    covering: _covering,
    ...rest
  } = state;
  if (hunks === undefined || hunks.length === 0) return ok(new Jump('stage-review', rest));
  const found = await covering(ports, context, state, hunks);
  if (found instanceof Jump) return ok(found);
  if (found instanceof Followed) {
    const followed = await follow(ports, context, state, found);
    return ok(
      new Jump('early-wait', {
        ...rest,
        ...(waiting === undefined ? {} : { waiting }),
        ...followed,
      }),
    );
  }
  if (found.length === 0) released(ports, context, waiting?.near ?? []);
  await unfollow(ports, context, state);
  const wait = waitOf(ports, waiting, found);
  const budget = overlapBudget(ports, state, wait !== undefined);
  const kept = { ...rest, ...followedOf(state), ...budget.kept };
  if (budget.waits && wait !== undefined)
    return ok(
      new Jump('early-wait', { ...kept, waiting: wait, holding: nearHeld(ports, wait.near) }),
    );
  const since = (wait ?? waiting)?.since;
  return ok(
    new Jump(
      'stage-review',
      since === undefined ? kept : { ...kept, waiting: { since, near: [] } },
    ),
  );
}

/**
 * Compares the run's change with the other open runs, as `claimed` says, and then with the open pull requests of its repository the read before found, whoever opened them, leaving out those an open run's claim already stands for: one that provably makes the same change is the change the run follows, and those that change some of the same lines differently are waited for as an open run is.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The checked state.
 * @param own The run's changed lines.
 * @returns The change the run follows, or the open runs and pull requests that change some of its lines differently.
 */
async function compared(
  ports: CardPorts,
  context: LocalContext,
  state: Checked,
  own: readonly ChangedLines[],
): Promise<Followed | readonly z.infer<typeof NearChange>[]> {
  const claims = (await ports.claims(context)).map((claim) => ({
    claim,
    likeness: likeness(own, claim.hunks),
  }));
  const covering = claims.find((entry) => entry.likeness === 'same')?.claim;
  if (covering !== undefined) return new Followed(covering);
  for (const { claim } of claims.filter((entry) => entry.likeness === 'unknown'))
    ports.unchecked(context, problem(errors, 'error_change_unknown', { title: claim.title }));
  const claimed = new Set(claims.map((entry) => entry.claim.pull));
  const { same, near = [] } = state.pending ?? {};
  if (same?.url !== undefined && !claimed.has(same.url))
    return new Followed({ title: same.title, pull: same.url });
  const waited = claims
    .filter((entry) => entry.likeness === 'different')
    .map(({ claim }) => ({
      title: claim.title,
      ...(claim.pull === undefined ? {} : { url: claim.pull }),
    }));
  const opened = near.filter((change) => change.url === undefined || !claimed.has(change.url));
  return [...waited, ...opened].slice(0, nearLimit);
}

/**
 * After a wait for other open runs: goes back to the first step of the check before it with the state the wait kept, less what the wait waited for, so both of its steps read afresh.
 * @param ports The ports.
 * @param context The step's context.
 * @param wait The wait step.
 * @param schema The state the wait kept.
 * @param next The check's first step.
 * @returns The jump back, or the failure to read the kept state.
 */
export async function overlapRechecked<S extends { readonly holding?: unknown }, T extends string>(
  ports: CardPorts,
  context: LocalContext,
  wait: string,
  schema: z.ZodType<S>,
  next: T,
): Promise<Result<Jump<T, Omit<S, 'holding'>>, CallFailure>> {
  const state = await carried(ports, context, wait, schema);
  if (!state.ok) return state;
  const { holding: _holding, ...rest } = state.value;
  return ok(new Jump(next, rest));
}
