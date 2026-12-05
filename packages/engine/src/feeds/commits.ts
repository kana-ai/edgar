import {
  err,
  ok,
  type FeedItem,
  type Forge,
  type PollPage,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { cleanedOf, misfitOf, wakes } from './items';
import { ownerOf, routeOf, type RoutedRepository, type Routing } from './routes';
import type { ClaimedFeed } from './types';

/** What routing asks about an item's commit: the forges by mount; the answers already known by forge mount, repository and commit, the commit's full id or false, kept for the feeder's life since whether a repository holds a commit never changes; whether a repository's branch reaches a commit, by the same key and branch; the questions a forge could not answer, by the same key, with when to ask again; the forge mounts that failed for a while, with when to ask them again; the mounts held back for a forge's answer, with when each was first held; and the clock. */
export interface CommitChecks {
  readonly forges: ReadonlyMap<string, Forge>;
  readonly known: Map<string, string | false>;
  readonly reached: Map<string, boolean>;
  readonly unsure: Map<string, number>;
  readonly paused: Map<string, number>;
  readonly held: Map<string, number>;
  readonly now: () => number;
}

/** What the forges said about an item's commit: the one project that holds it, or whose branch reaches it when several hold it; no project; several projects; or that a forge could not tell. */
export type CommitVerdict =
  | { readonly kind: 'one'; readonly project: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'several' }
  | { readonly kind: 'unknown' };

/**
 * shortcut: past this many entries a map of answers is forgotten and asked again, so a feeder that names endless commits cannot grow them without bound; keep them per repository if that ever costs real calls.
 */
const entryLimit = 10_000;

/**
 * shortcut: a project with more repositories than this is not asked, so one item costs a bounded number of calls; raise it if a workspace needs more.
 */
const repositoryLimit = 10;

/** How long a forge mount whose call failed for a while is left alone when its failure names no time to wait. */
const pauseMilliseconds = 60_000;

/** How long a question a forge refused, such as a repository it cannot see, or answered no to, such as a commit not pushed yet, is not asked again. */
const unsureMilliseconds = 15 * 60_000;

/**
 * Stores an entry in a bounded map, forgetting every entry first once it is full.
 * @param map The map.
 * @param key The key.
 * @param value The value.
 */
function remember<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.size >= entryLimit) map.clear();
  map.set(key, value);
}

/** A forge's answer to one question, or why there is none: the forge mount is paused after a failure that may pass, such as a rate limit, or the question cannot be answered here, such as a repository the forge cannot see or a forge that cannot be asked it. */
type Asked<T> = { readonly value: T } | 'paused' | 'gap';

/**
 * Answers one question about a repository from what is known, else asks its forge: a forge mount that failed is not asked until its wait is over, the time its failure names or a minute, and a question the forge refused because it cannot find or show the repository is not asked again for a while.
 * @param repository The repository and its forge mount.
 * @param key The question's key in what is known.
 * @param checks The forges and what is known.
 * @param asking The answers known to this kind of question, and the call that asks the forge, which gives undefined when the forge cannot be asked this.
 * @param asking.known The answers known to this kind of question.
 * @param asking.call Asks the forge.
 * @returns The answer, or why there is none.
 */
async function answered<T extends string | boolean>(
  repository: RoutedRepository,
  key: string,
  checks: CommitChecks,
  asking: {
    readonly known: Map<string, T>;
    readonly call: (forge: Forge) => Promise<Result<T, ProviderError> | undefined>;
  },
): Promise<Asked<T>> {
  const known = asking.known.get(key);
  if (known !== undefined) return { value: known };
  const waiting = (until: number | undefined) => until !== undefined && until > checks.now();
  if (waiting(checks.paused.get(repository.forge))) return 'paused';
  if (waiting(checks.unsure.get(key))) return 'gap';
  const forge = checks.forges.get(repository.forge);
  const answer = forge === undefined ? undefined : await asking.call(forge);
  if (answer === undefined) return 'gap';
  const now = checks.now();
  if (answer.ok) {
    if (answer.value === false) remember(checks.unsure, key, now + unsureMilliseconds);
    else remember(asking.known, key, answer.value);
    return { value: answer.value };
  }
  if (answer.error.kind === 'not_found' || answer.error.kind === 'denied') {
    remember(checks.unsure, key, now + unsureMilliseconds);
    return 'gap';
  }
  const until = answer.error.retryAt?.getTime() ?? now + pauseMilliseconds;
  remember(checks.paused, repository.forge, until);
  return 'paused';
}

/** A repository that holds a commit, with the commit's full id there. */
interface Held {
  readonly repository: RoutedRepository;
  readonly sha: string;
}

/**
 * Asks a forge whether a repository holds a commit, reading a commit it does not know there as false.
 * @param forge The forge.
 * @param repository The repository.
 * @param commit The commit id.
 * @param signal Cancels the call.
 * @returns The commit's full id, false, or the failure; undefined when the forge cannot tell.
 */
async function heldOf(
  forge: Forge,
  repository: RoutedRepository,
  commit: string,
  signal: AbortSignal,
): Promise<Result<string | false, ProviderError> | undefined> {
  const answer = await forge.hasCommit?.(repository.name, commit, signal);
  if (answer === undefined) return undefined;
  return answer.ok ? ok(answer.value ?? false) : err(answer.error);
}

/**
 * Asks a forge whether a repository's branch reaches a commit it holds: it reads the branch's head and whether that head holds the commit.
 * @param forge The forge.
 * @param held The repository, with its branch, and the commit's full id there.
 * @param signal Cancels the calls.
 * @returns Whether the branch reaches it, false when the branch is gone, or the failure; undefined when the forge cannot compare commits.
 */
async function reachOf(
  forge: Forge,
  held: Held,
  signal: AbortSignal,
): Promise<Result<boolean, ProviderError> | undefined> {
  const contains = forge.contains;
  if (contains === undefined) return undefined;
  const head = await forge.head(held.repository.name, held.repository.branch, signal);
  if (!head.ok) return err(head.error);
  if (head.value === undefined) return ok(false);
  return contains(held.repository.name, held.sha, head.value, signal);
}

/**
 * Finds the repositories of a project that hold a commit, asking each one's forge once at most; a project with no repositories to ask, or too many, holds none, and so does a repository that cannot be asked, since waiting on either would never end.
 * @param project The project, with the repositories a forge mount can be asked about.
 * @param commit The commit id.
 * @param checks The forges and what is known.
 * @param signal Cancels the calls.
 * @returns The repositories that hold it, with its full id there, or undefined while a forge mount is paused.
 */
async function holdingOf(
  project: Routing['projects'][number],
  commit: string,
  checks: CommitChecks,
  signal: AbortSignal,
): Promise<readonly Held[] | undefined> {
  const repositories = project.repositories ?? [];
  if (repositories.length > repositoryLimit) return [];
  const holding: Held[] = [];
  for (const repository of repositories) {
    const key = `${repository.forge}:${repository.name}:${commit}`;
    const call = (forge: Forge) => heldOf(forge, repository, commit, signal);
    const asked = await answered(repository, key, checks, { known: checks.known, call });
    if (asked === 'paused') return undefined;
    if (asked !== 'gap' && asked.value !== false) holding.push({ repository, sha: asked.value });
  }
  return holding;
}

/**
 * Narrows the projects that hold a commit to those whose branch reaches it, since a fork or a shared history holds a commit its own branch never took; a branch that cannot be compared reaches nothing.
 * @param holders The projects that hold the commit, with the repositories that do.
 * @param checks The forges and what is known.
 * @param signal Cancels the calls.
 * @returns The projects whose branch reaches it, or undefined while a forge mount is paused.
 */
async function reachingOf(
  holders: readonly { readonly project: string; readonly holding: readonly Held[] }[],
  checks: CommitChecks,
  signal: AbortSignal,
): Promise<readonly string[] | undefined> {
  const reaching: string[] = [];
  for (const { project, holding } of holders) {
    for (const held of holding) {
      const { forge, name, branch } = held.repository;
      const key = `${forge}:${name}:${branch}:${held.sha}`;
      const call = (each: Forge) => reachOf(each, held, signal);
      const asked = await answered(held.repository, key, checks, { known: checks.reached, call });
      if (asked === 'paused') return undefined;
      if (asked === 'gap' || !asked.value) continue;
      reaching.push(project);
      break;
    }
  }
  return reaching;
}

/**
 * Asks which project of a shared mount holds a commit, each repository once at most: the one project whose repositories hold it, else, when several do, the one whose branch reaches it; unknown only while a forge mount is paused, so a gap that will not pass never holds a page.
 * @param commit The commit id.
 * @param routing The mount's routing, whose projects are the only candidates.
 * @param checks The forges and what is known.
 * @param signal Cancels the calls.
 * @returns The verdict.
 */
async function verdictOf(
  commit: string,
  routing: Routing,
  checks: CommitChecks,
  signal: AbortSignal,
): Promise<CommitVerdict> {
  const holders: { project: string; holding: readonly Held[] }[] = [];
  for (const project of routing.projects) {
    const holding = await holdingOf(project, commit, checks, signal);
    if (holding === undefined) return { kind: 'unknown' };
    if (holding.length > 0) holders.push({ project: project.name, holding });
  }
  const [holder, ...more] = holders;
  if (holder === undefined) return { kind: 'none' };
  if (more.length === 0) return { kind: 'one', project: holder.project };
  const reaching = await reachingOf(holders, checks, signal);
  if (reaching === undefined) return { kind: 'unknown' };
  const [reached, ...others] = reaching;
  return reached !== undefined && others.length === 0
    ? { kind: 'one', project: reached }
    : { kind: 'several' };
}

/**
 * Finds the projects of a shared mount whose commits no forge can be asked about, which turns routing by commit off for the whole mount, with why: none of its repositories names a forge, or one is not owner/name; it has more repositories than are asked; or its forge cannot look up commits.
 * @param routing The mount's routing.
 * @param forges The forges by mount.
 * @returns Each such project with why, and whether any project of the mount could be asked.
 */
export function commitGaps(
  routing: Routing,
  forges: ReadonlyMap<string, Forge>,
): { readonly gaps: readonly { project: string; why: string }[]; readonly askable: boolean } {
  const gaps = routing.projects.flatMap((project) => {
    const repositories = project.repositories ?? [];
    const blind = repositories.find((each) => forges.get(each.forge)?.hasCommit === undefined);
    const why =
      repositories.length === 0
        ? 'no repository a forge can be asked about'
        : repositories.length > repositoryLimit
          ? `more than ${repositoryLimit} repositories`
          : blind === undefined
            ? undefined
            : `forge ${blind.forge} cannot look up commits`;
    return why === undefined ? [] : [{ project: project.name, why }];
  });
  return { gaps, askable: gaps.length < routing.projects.length };
}

/**
 * Starts what routing knows about commits for a feeder's life: nothing yet, with the given forges and clock.
 * @param forges The forges by mount.
 * @param now The clock, in milliseconds.
 * @returns The checks.
 */
export function commitChecksOf(
  forges: ReadonlyMap<string, Forge>,
  now: () => number = Date.now,
): CommitChecks {
  const fresh = { known: new Map(), reached: new Map(), unsure: new Map(), paused: new Map() };
  return { forges, ...fresh, held: new Map(), now };
}

/** A commit id a forge can be asked about: 7 to 40 lowercase hex digits. */
const commitShape = /^[0-9a-f]{7,40}$/;

/** The longest a mount is held back while a paused forge cannot tell which project holds an item's commit; after it, the page goes on, its items route by the rules after the commit, and the routes are noted. */
const holdMilliseconds = 60 * 60_000;

/**
 * Tells whether an item's commit is worth asking about: it fits its columns, would wake a run, and names a commit id of 7 to 40 lowercase hex digits.
 * @param feed The polled feed.
 * @param item The item.
 * @returns True when it is.
 */
function askable(feed: Pick<ClaimedFeed, 'created_at'>, item: FeedItem): boolean {
  return (
    misfitOf(item) === undefined &&
    wakes(feed, item) &&
    item.commit !== undefined &&
    commitShape.test(item.commit)
  );
}

/**
 * Reads which of a page's items a project of the shared mount already ran, since such an item stays with that project and its commit is never asked about.
 * @param database The typed database.
 * @param extension The polled mount.
 * @param page The page.
 * @param routing The mount's routing, or undefined when one project reads it.
 * @returns The upstream ids of the items a project already ran, or the database failure.
 */
export async function ownedOf(
  database: Database,
  extension: string,
  page: PollPage,
  routing: Routing | undefined,
): Promise<Result<ReadonlySet<string>, DatabaseFailure>> {
  const committed = page.items.filter((item) => item.commit !== undefined);
  if (routing === undefined || committed.length === 0) return ok(new Set());
  return transaction(database, async (open) => {
    const owned = new Set<string>();
    for (const item of committed) {
      const owner = await ownerOf(open, extension, item.upstreamId, routing);
      if (owner !== undefined) owned.add(item.upstreamId);
    }
    return ok(owned);
  });
}

/**
 * Asks, before a page's transaction, which project holds the commit of each item of a shared mount that would wake a run, that no project ran yet, and that no label routes, so no forge call runs while the transaction is open.
 * @param feed The polled feed.
 * @param page The page.
 * @param routing The mount's routing, or undefined when one project reads it.
 * @param checks The forges and what is known, or undefined when routing asks no forge.
 * @param asking The items a project already ran, and the signal that cancels the calls.
 * @param asking.owned The upstream ids of the items a project already ran.
 * @param asking.signal Cancels the calls.
 * @returns The verdict by item upstream id, for the items asked about.
 */
export async function holdersOf(
  feed: Pick<ClaimedFeed, 'created_at'>,
  page: PollPage,
  routing: Routing | undefined,
  checks: CommitChecks | undefined,
  asking: { readonly owned: ReadonlySet<string>; readonly signal: AbortSignal },
): Promise<ReadonlyMap<string, CommitVerdict>> {
  const verdicts = new Map<string, CommitVerdict>();
  if (routing === undefined || checks === undefined) return verdicts;
  for (const item of page.items.filter((each) => askable(feed, each))) {
    if (asking.owned.has(item.upstreamId) || item.commit === undefined) continue;
    if (routeOf(cleanedOf(item), routing).rule === 'label') continue;
    verdicts.set(item.upstreamId, await verdictOf(item.commit, routing, checks, asking.signal));
  }
  return verdicts;
}

/**
 * Tells whether a page waits for the next poll because a paused forge mount could not tell which project holds an item's commit, so the item is not handed to a fallback project for good. The mount's clock starts at its first held poll and stops only when a page goes on, so a mount waits at most `holdMilliseconds` however its items change.
 * @param extension The polled mount.
 * @param page The page.
 * @param verdicts The verdict by item upstream id.
 * @param checks The clock and when each mount was first held, or undefined when routing asks no forge.
 * @returns True when the page waits.
 */
export function heldBack(
  extension: string,
  page: PollPage,
  verdicts: ReadonlyMap<string, CommitVerdict>,
  checks: CommitChecks | undefined,
): boolean {
  if (checks === undefined) return false;
  const now = checks.now();
  const since = checks.held.get(extension) ?? now;
  const unknown = page.items.some((item) => verdicts.get(item.upstreamId)?.kind === 'unknown');
  const waits = unknown && now - since < holdMilliseconds;
  if (waits) checks.held.set(extension, since);
  else checks.held.delete(extension);
  return waits;
}
