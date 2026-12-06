import {
  ok,
  runId,
  type ErrorKind,
  type FeedItem,
  type FleetRelease,
  type Forge,
  type ProjectId,
  type Releases,
  type Result,
  type RunId,
} from '@edgar/core';
import {
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import { z } from 'zod';
import { owe } from '../delivery/owe';
import { clean, clipBytes } from './text';
import { DeployWatch, holds } from './deploys';
import { familyRuns, nextNumber, stale, workedText, type Family } from './family';
import { trackerCard } from './mirror';

/** What intake asks about a new sighting of a card whose run succeeded with a fix: the releases and forges by mount, and the compare answers already known, shared with the deploy watch since whether one commit holds another never changes. */
export interface FixChecks {
  readonly releases: ReadonlyMap<string, Releases>;
  readonly forges: ReadonlyMap<string, Forge>;
  readonly held: Map<string, boolean>;
}

/** A run that ended a card before: its id, and the card it comments on when its feed writes back somewhere. */
interface EarlierRun {
  readonly id: RunId;
  readonly card: { readonly extension: string; readonly target: string } | undefined;
}

/** The run that fixed a card: an earlier run, and the deploy it waited for. */
interface FixedRun extends EarlierRun {
  readonly watch: DeployWatch;
}

/** The run a new sighting is judged by: the run that fixed the card, with the next recurrence's number, or the run that declined it, with what it said. */
type Earlier =
  | { readonly kind: 'fixed'; readonly fixed: FixedRun; readonly n: number }
  | {
      readonly kind: 'declined';
      readonly declined: EarlierRun;
      readonly said: string;
      readonly runs: FamilyRun[];
    };

/** A run of a card's family as a decline is judged against: its text, when it ended, and whether a feed or a person started it. */
type FamilyRun = Awaited<ReturnType<typeof familyRuns>>[number];

/** What a sighting of a card that ran before means: the card is told why no run starts, in the comment slot it is told in, with the reason in short, when the build seen lacks the fix or cannot be placed, or when Edgar declined the card before; or the build seen holds the fix, so the fix did not hold and recurrence `n` of the fixed run starts; or a card Edgar declined came back with other facts, or with the same facts once its one recheck is due, so run `n` of the family starts. */
export type Sighting =
  | {
      readonly kind: 'told';
      readonly earlier: EarlierRun;
      readonly slot: string;
      readonly text: string;
      readonly reason: string;
    }
  | { readonly kind: 'recurred'; readonly fixed: FixedRun; readonly n: number }
  | { readonly kind: 'again'; readonly n: number };

/** The sighting fields a run carries, each kept only when it is well formed. */
export interface Seen {
  readonly seenAt?: string;
  readonly seenCommit?: string;
  readonly environment?: string;
  readonly fingerprint?: string;
}

/** Where one sighting's build stands against the fix. */
type Verdict =
  | { readonly kind: 'holds' | 'lacks' | 'undecided' }
  | { readonly kind: 'unplaced'; readonly reason: string };

/** One page's questions: the checks, the stop signal, the placements asked so far by target, and how many questions were asked. */
interface Asking {
  readonly checks: FixChecks;
  readonly signal: AbortSignal;
  readonly placements: Map<string, ReturnType<Releases['running']>>;
  asked: number;
}

/**
 * shortcut: past this many new questions a page is held, and the next tick asks again with the compare answers kept; a page naming more release targets than this never moves, so raise it, or keep placements across ticks, if a feeder ever sends one.
 */
const questionLimit = 20;

const fullCommit = /^[0-9a-f]{40}$/;
const seenTime = z.iso.datetime({ offset: true });

/** What a release provider's failure says on a card, by its kind, so no vendor text reaches the card. */
const providerSays = {
  invalid: 'refused the question as malformed',
  rejected: 'refused the question',
  unauthenticated: 'did not accept its sign-in',
  denied: 'does not allow EDGAR to read it',
  not_found: 'does not know the service',
  conflict: 'reported a conflict',
  rate_limited: 'asked EDGAR to slow down',
  unavailable: 'did not answer',
  internal: 'failed on its side',
} as const satisfies Record<ErrorKind, string>;

/**
 * The sighting an item carries, its environment and fingerprint cleaned and clipped, and a time or commit that is not well formed left out.
 * @param item The item.
 * @returns The sighting fields, none when the item is no sighting.
 */
export function seenOf(
  item: Pick<FeedItem, 'seenAt' | 'seenCommit' | 'environment' | 'fingerprint'>,
): Seen {
  const at = seenTime.safeParse(item.seenAt);
  const environment = clipBytes(clean(item.environment ?? ''), 100);
  const fingerprint = clipBytes(clean(item.fingerprint ?? ''), 200);
  return {
    ...(fingerprint === '' ? {} : { fingerprint }),
    ...(at.success ? { seenAt: at.data } : {}),
    ...(item.seenCommit !== undefined && fullCommit.test(item.seenCommit)
      ? { seenCommit: item.seenCommit }
      : {}),
    ...(environment === '' ? {} : { environment }),
  };
}

/** The most a stored sighting counts, as the database keeps it. */
const countLimit = 2_147_483_647;

/**
 * What a sighting keeps on its stored item: its fingerprint, how many times it was seen, and when first and last, each left out when not well formed.
 * @param item The item.
 * @returns The item's sighting columns, all null when it is no sighting.
 */
export function sightingOf(
  item: Pick<
    FeedItem,
    'seenAt' | 'firstSeenAt' | 'seenCount' | 'seenCommit' | 'environment' | 'fingerprint'
  >,
): {
  readonly fingerprint: string | null;
  readonly seen_count: number | null;
  readonly first_seen_at: Date | null;
  readonly last_seen_at: Date | null;
} {
  const seen = seenOf(item);
  const first = seenTime.safeParse(item.firstSeenAt);
  const count = item.seenCount ?? 0;
  return {
    fingerprint: seen.fingerprint ?? null,
    seen_count: Number.isSafeInteger(count) && count >= 1 && count <= countLimit ? count : null,
    first_seen_at: first.success ? new Date(first.data) : null,
    last_seen_at: seen.seenAt === undefined ? null : new Date(seen.seenAt),
  };
}

/**
 * Spends one question of the page, when any are left.
 * @param asking The page's questions.
 * @returns Whether the question may be asked.
 */
function spend(asking: Asking): boolean {
  if (asking.asked >= questionLimit) return false;
  asking.asked += 1;
  return true;
}

/**
 * The family a sighting is matched against, and the key it is looked up by.
 * @param extension The polled mount.
 * @param item The item.
 * @param seen Its sighting fields.
 * @returns The family and its lookup key.
 */
function familyOf(
  extension: string,
  item: Pick<FeedItem, 'upstreamId'>,
  seen: Seen,
): { readonly family: Family; readonly lookup: string } {
  if (seen.fingerprint === undefined)
    return {
      family: { key: `${extension}:${item.upstreamId}`, ticket: item.upstreamId },
      lookup: `key:${extension}:${item.upstreamId}`,
    };
  return {
    family: { extension, fingerprint: seen.fingerprint },
    lookup: `fingerprint:${extension}:${seen.fingerprint}`,
  };
}

/** The codes a declined card's run ends with: Edgar declined it, or declined it because another part of its change was declined. */
const declinedCodes: ReadonlySet<string> = new Set(['error_flow_declined', 'error_flow_followed']);

/**
 * Reads the run a new sighting is judged by, the newest run of its family: the run that declined the card, or the run that fixed it, when that run succeeded after waiting for its fix to deploy; the next recurrence's number comes with a fix, one past the highest the family used, so its trigger key stays unique.
 * @param open The transaction.
 * @param family The card's trigger key, or the mount and fingerprint of its sightings.
 * @param project The project whose runs count, or undefined on a mount several projects share, where the project that ran the card keeps it.
 * @returns The declined or fixed run, or undefined when the card has no such run.
 */
async function earlierOf(
  open: DatabaseTransaction,
  family: Family,
  project: ProjectId | undefined,
): Promise<Earlier | undefined> {
  const runs = await familyRuns(open, family, project);
  const latest = runs[0];
  if (latest === undefined) return undefined;
  const card = trackerCard(latest.settings, latest.ticket);
  const id = runId.parse(latest.id);
  if (latest.status === 'cancelled' && declinedCodes.has(latest.code ?? ''))
    return { kind: 'declined', declined: { id, card }, said: latest.said ?? '', runs };
  if (latest.status !== 'succeeded') return undefined;
  const waits = await open
    .selectFrom('steps')
    .select('input')
    .where('run_id', '=', latest.id)
    .where('kind', '=', 'wait')
    .orderBy('seq', 'desc')
    .execute();
  const watch = waits.map((wait) => DeployWatch.safeParse(wait.input)).find((read) => read.success);
  if (watch === undefined || !watch.success) return undefined;
  return { kind: 'fixed', fixed: { id, card, watch: watch.data }, n: nextNumber(runs) };
}

/**
 * The builds a sighting may have been seen on: the commit it names, else every fleet of its environment, when each was deployed before it was seen.
 * @param seen The sighting.
 * @param watch The deploy the fix waited for.
 * @param asking The page's questions.
 * @returns The builds, or the verdict when they cannot be named.
 */
async function buildsOf(
  seen: Seen,
  watch: DeployWatch,
  asking: Asking,
): Promise<readonly string[] | Verdict> {
  if (seen.seenCommit !== undefined) return [seen.seenCommit];
  const environment = seen.environment ?? watch.environment;
  const releases = asking.checks.releases.get(watch.releases);
  if (releases === undefined)
    return { kind: 'unplaced', reason: `the releases mount ${watch.releases} is not loaded` };
  const key = `${watch.releases}:${watch.service}:${environment}`;
  const known = asking.placements.get(key);
  if (known === undefined && !spend(asking)) return { kind: 'undecided' };
  const asked = known ?? releases.running({ service: watch.service, environment }, asking.signal);
  asking.placements.set(key, asked);
  const placement = await asked;
  if (!placement.ok) {
    const { kind, code } = placement.error;
    return { kind: 'unplaced', reason: `the release provider ${providerSays[kind]} (${code})` };
  }
  const fleets: readonly FleetRelease[] =
    placement.value.kind === 'placed' ? placement.value.fleets : [];
  if (fleets.length === 0)
    return { kind: 'unplaced', reason: `nothing is known to run in ${environment}` };
  const at = seen.seenAt === undefined ? Number.POSITIVE_INFINITY : Date.parse(seen.seenAt);
  if (fleets.some((fleet) => Date.parse(fleet.deployedAt) > at))
    return { kind: 'unplaced', reason: `${environment} was deployed again after it was seen` };
  return fleets.map((fleet) => fleet.commit);
}

/**
 * Judges a sighting against the fix: it holds when every build it may have been seen on holds the fix, and lacks it when one does not.
 * @param seen The sighting.
 * @param watch The deploy the fix waited for.
 * @param asking The page's questions.
 * @returns The verdict.
 */
async function judge(seen: Seen, watch: DeployWatch, asking: Asking): Promise<Verdict> {
  const builds = await buildsOf(seen, watch, asking);
  if ('kind' in builds) return builds;
  const forge = asking.checks.forges.get(watch.forge);
  if (forge === undefined)
    return { kind: 'unplaced', reason: `the forge mount ${watch.forge} is not loaded` };
  for (const build of builds) {
    const known = asking.checks.held.has(`${watch.repository}:${watch.commit}:${build}`);
    if (!known && !spend(asking)) return { kind: 'undecided' };
    const held = await holds(forge, watch, build, {
      held: asking.checks.held,
      signal: asking.signal,
    });
    if (held === undefined || !held.ok)
      return { kind: 'unplaced', reason: `the forge cannot tell whether ${build} holds the fix` };
    if (!held.value) return { kind: 'lacks' };
  }
  return { kind: 'holds' };
}

/**
 * What the fixed card is told when a sighting starts no run.
 * @param verdict Why: the build lacks the fix, or it cannot be placed.
 * @param seen The sighting.
 * @param fix The fix's commit.
 * @returns The comment.
 */
function toldText(verdict: Verdict, seen: Seen, fix: string): string {
  const where = seen.environment === undefined ? '' : ` in ${seen.environment}`;
  const short = fix.slice(0, 7);
  return verdict.kind === 'unplaced'
    ? `This was seen again${where}, but Edgar cannot tell whether that build holds the fix ${short}: ${verdict.reason}. No new run was started; please check it.`
    : `This was seen again${where} on a build that does not hold the fix ${short} yet, so no new run was started. It should stop once the fix is deployed there.`;
}

/**
 * What a sighting of a card Edgar declined means: its fingerprint is its facts, so the decline holds until its one recheck is due (`stale`), when the next run of the family starts; never on the sighting's own text, which counts sightings and keeps the numbers a log line carries.
 * @param earlier The run that declined the card, with the family's runs.
 * @param seen The sighting's fields.
 * @returns The sighting.
 */
function declinedOrAgain(earlier: Extract<Earlier, { kind: 'declined' }>, seen: Seen): Sighting {
  const ended = earlier.runs[0]?.finished_at ?? null;
  if (stale(ended, workedText(earlier.runs, undefined), new Date()))
    return { kind: 'again', n: nextNumber(earlier.runs) };
  return declinedAgain(earlier, seen);
}

/**
 * What a sighting of a card Edgar declined means: the card is asked once whether the decline still holds, and no run starts.
 * @param declined The run that declined the card, and what it said.
 * @param seen The sighting.
 * @returns The told sighting.
 */
function declinedAgain(declined: Extract<Earlier, { kind: 'declined' }>, seen: Seen): Sighting {
  const where = seen.environment === undefined ? '' : ` in ${seen.environment}`;
  const text = [
    `This was reported again${where} after Edgar closed it without a change, so no new run was started. Does that decision still hold?`,
    declined.said,
    'If it does not, retry the declined run.',
  ];
  return {
    kind: 'told',
    earlier: declined.declined,
    slot: 'comment:declined-again',
    text: text.filter((line) => line !== '').join(' '),
    reason: 'Edgar declined the card before',
  };
}

/**
 * What a sighting of a fixed card means once its build is judged: a recurrence of the fixed run when the build holds the fix, else the card is told why no run starts, at most once a day.
 * @param fixed The run that fixed the card, and the next recurrence's number.
 * @param verdict Where the build seen stands against the fix.
 * @param seen The sighting.
 * @param day The comment slot of the day.
 * @returns The sighting.
 */
function fixedAgain(
  fixed: Extract<Earlier, { kind: 'fixed' }>,
  verdict: Exclude<Verdict, { kind: 'undecided' }>,
  seen: Seen,
  day: string,
): Sighting {
  if (verdict.kind === 'holds') return { kind: 'recurred', fixed: fixed.fixed, n: fixed.n };
  return {
    kind: 'told',
    earlier: fixed.fixed,
    slot: day,
    text: toldText(verdict, seen, fixed.fixed.watch.commit),
    reason:
      verdict.kind === 'unplaced' ? verdict.reason : 'the build seen does not hold the fix yet',
  };
}

/**
 * The key a page's sightings are found by: an item's upstream id and version.
 * @param item The item.
 * @returns The key.
 */
export function sightingKey(item: Pick<FeedItem, 'upstreamId' | 'version'>): string {
  return `${item.upstreamId}\n${item.version}`;
}

/**
 * Decides each sighting of a page whose card a run fixed before: told when the build seen lacks the fix or cannot be placed, recurred when it holds the fix; asked before the page's transaction, so no vendor call holds it open.
 * @param database The typed database.
 * @param feed The mount, and the project whose runs count, or undefined on a shared mount.
 * @param items The page's items that wake a run.
 * @param asking The checks and the stop signal.
 * @returns The sightings by item, undefined when the page asked too many questions and must wait, or the database failure.
 */
export async function sightingsOf(
  database: Database,
  feed: { readonly extension: string; readonly project: ProjectId | undefined },
  items: readonly FeedItem[],
  asking: Pick<Asking, 'checks' | 'signal'>,
): Promise<Result<ReadonlyMap<string, Sighting> | undefined, DatabaseFailure>> {
  const seen = items.flatMap((item) => {
    const fields = seenOf(item);
    return Object.keys(fields).length === 0 ? [] : [{ item, fields }];
  });
  if (seen.length === 0) return ok(new Map());
  const families = new Map(
    seen.map(({ item, fields }) => {
      const { family, lookup } = familyOf(feed.extension, item, fields);
      return [lookup, family];
    }),
  );
  const found = await transaction(database, async (open) => {
    const earlier = new Map<string, Earlier | undefined>();
    for (const [lookup, family] of families)
      earlier.set(lookup, await earlierOf(open, family, feed.project));
    return ok(earlier);
  });
  if (!found.ok) return found;
  const page: Asking = { ...asking, placements: new Map(), asked: 0 };
  const day = `comment:recurrence:${new Date().toISOString().slice(0, 10)}`;
  const sightings = new Map<string, Sighting>();
  for (const { item, fields } of seen) {
    const earlier = found.value.get(familyOf(feed.extension, item, fields).lookup);
    if (earlier === undefined) continue;
    if (earlier.kind === 'declined') {
      sightings.set(sightingKey(item), declinedOrAgain(earlier, fields));
      continue;
    }
    const verdict = await judge(fields, earlier.fixed.watch, page);
    if (verdict.kind === 'undecided') return ok(undefined);
    sightings.set(sightingKey(item), fixedAgain(earlier, verdict, fields, day));
  }
  return ok(sightings);
}

/**
 * Tells the card why a sighting starts no run, once per slot: a fixed card at most once a day, a declined card once; the slot is owed only when nothing was owed there yet.
 * @param open The page's transaction.
 * @param sighting The sighting that starts no run.
 * @returns Once the comment is owed, or nothing when the card writes back nowhere or was told in that slot.
 */
export async function tell(
  open: DatabaseTransaction,
  sighting: Extract<Sighting, { readonly kind: 'told' }>,
): Promise<void> {
  const card = sighting.earlier.card;
  if (card === undefined) return;
  const slot = sighting.slot;
  const told = await open
    .selectFrom('owed_writes')
    .select('id')
    .where('extension', '=', card.extension)
    .where('target', '=', card.target)
    .where('slot', '=', slot)
    .executeTakeFirst();
  if (told !== undefined) return;
  await owe(open, { ...card, slot, desired: sighting.text, runId: sighting.earlier.id });
}
