import type { FeedItem, Forge, PollPage } from '@edgar/core';
import { cleanedOf, misfitOf, wakes } from './items';
import { routeOf, type RoutedRepository, type Routing } from './routes';
import type { ClaimedFeed } from './types';

/** What routing asks about an item's commit: the forges by mount, and the answers already known by forge mount, repository and commit, kept for the feeder's life since whether a repository holds a commit never changes. */
export interface CommitChecks {
  readonly forges: ReadonlyMap<string, Forge>;
  readonly known: Map<string, boolean>;
}

/** A commit id a forge can be asked about: 7 to 40 lowercase hex digits. */
const commitShape = /^[0-9a-f]{7,40}$/;

/**
 * shortcut: past this many answers the known answers are forgotten and asked again, so a feeder that names endless commits cannot grow them without bound; keep them per repository if that ever costs real calls.
 */
const knownLimit = 10_000;

/**
 * shortcut: a project with more repositories than this is not asked, so one item costs a bounded number of calls; raise it if a workspace needs more.
 */
const repositoryLimit = 10;

/**
 * Asks a repository's forge whether it holds a commit, or reads the answer already known.
 * @param repository The repository and its forge mount.
 * @param commit The commit id.
 * @param checks The forges and the known answers.
 * @param signal Cancels the call.
 * @returns Whether it holds the commit, or undefined when the forge cannot tell.
 */
async function holds(
  repository: RoutedRepository,
  commit: string,
  checks: CommitChecks,
  signal: AbortSignal,
): Promise<boolean | undefined> {
  const key = `${repository.forge}:${repository.name}:${commit}`;
  const known = checks.known.get(key);
  if (known !== undefined) return known;
  const ask = checks.forges.get(repository.forge)?.hasCommit;
  if (ask === undefined) return undefined;
  const answer = await ask(repository.name, commit, signal);
  if (!answer.ok) return undefined;
  if (checks.known.size >= knownLimit) checks.known.clear();
  checks.known.set(key, answer.value);
  return answer.value;
}

/**
 * Tells whether any repository of a project holds a commit, asking each one's forge once at most.
 * @param project The project, with the repositories a forge mount can be asked about.
 * @param commit The commit id.
 * @param checks The forges and the known answers.
 * @param signal Cancels the calls.
 * @returns True when one holds it, false when none does, or undefined when the project names no repositories to ask, has too many, or a forge cannot tell.
 */
async function projectHolds(
  project: Routing['projects'][number],
  commit: string,
  checks: CommitChecks,
  signal: AbortSignal,
): Promise<boolean | undefined> {
  const repositories = project.repositories ?? [];
  if (repositories.length === 0 || repositories.length > repositoryLimit) return undefined;
  let unsure = false;
  for (const repository of repositories) {
    const held = await holds(repository, commit, checks, signal);
    if (held === true) return true;
    unsure ||= held === undefined;
  }
  return unsure ? undefined : false;
}

/**
 * Finds the one project of a shared mount whose repository holds a commit, asking each project's forge once at most; none when no project or several hold it, or when any forge cannot tell, so routing falls back as before.
 * @param commit The commit id.
 * @param routing The mount's routing, whose projects are the only candidates.
 * @param checks The forges and the known answers.
 * @param signal Cancels the calls.
 * @returns The project's name, or undefined.
 */
async function holderOf(
  commit: string,
  routing: Routing,
  checks: CommitChecks,
  signal: AbortSignal,
): Promise<string | undefined> {
  const found: string[] = [];
  for (const project of routing.projects) {
    const held = await projectHolds(project, commit, checks, signal);
    if (held === undefined) return undefined;
    if (held) found.push(project.name);
  }
  const [holder, ...more] = found;
  return more.length === 0 ? holder : undefined;
}

/**
 * Finds, before a page's transaction, the project whose repository holds the commit of each item of a shared mount that would wake a run and that no label routes, so no forge call runs while the transaction is open.
 * @param feed The polled feed.
 * @param page The page.
 * @param routing The mount's routing, or undefined when one project reads it.
 * @param checks The forges and the known answers, or undefined when routing asks no forge.
 * @param signal Cancels the calls.
 * @returns The project by item upstream id, for the items one project's repository holds.
 */
export async function holdersOf(
  feed: Pick<ClaimedFeed, 'created_at'>,
  page: PollPage,
  routing: Routing | undefined,
  checks: CommitChecks | undefined,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, string>> {
  const holders = new Map<string, string>();
  if (routing === undefined || checks === undefined) return holders;
  for (const item of page.items.filter((each) => askable(feed, each))) {
    const decided = routeOf(cleanedOf(item), routing).rule;
    if (decided === 'label' || item.commit === undefined) continue;
    const holder = await holderOf(item.commit, routing, checks, signal);
    if (holder !== undefined) holders.set(item.upstreamId, holder);
  }
  return holders;
}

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
