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
import { sql } from 'kysely';
import { z } from 'zod';
import { owe } from '../delivery/owed';
import { clean, clipBytes } from './comments';
import { DeployWatch, holds } from './deploys';

/** What intake asks about a new sighting of a card whose run succeeded with a fix: the releases and forges by mount, and the compare answers already known, shared with the deploy watch since whether one commit holds another never changes. */
export interface FixChecks {
  readonly releases: ReadonlyMap<string, Releases>;
  readonly forges: ReadonlyMap<string, Forge>;
  readonly held: Map<string, boolean>;
}

/** The run that fixed a card: its id, the card it comments on when its feed writes back somewhere, and the deploy it waited for. */
interface FixedRun {
  readonly id: RunId;
  readonly card: { readonly extension: string; readonly target: string } | undefined;
  readonly watch: DeployWatch;
}

/** What a sighting of a fixed card means: the fixed card is told why no run starts, with the reason in short, or the build seen holds the fix, so the fix did not hold and recurrence `n` of the fixed run starts. */
export type Sighting =
  | {
      readonly kind: 'told';
      readonly fixed: FixedRun;
      readonly text: string;
      readonly reason: string;
    }
  | { readonly kind: 'recurred'; readonly fixed: FixedRun; readonly n: number };

/** The sighting fields a run carries, each kept only when it is well formed. */
export interface Seen {
  readonly seenAt?: string;
  readonly seenCommit?: string;
  readonly environment?: string;
  readonly fingerprint?: string;
}

/** The runs a sighting is matched against: those of the card's trigger key and its recurrences, or, when the sighting has a fingerprint, those of the mount whose item had that fingerprint. */
type Family =
  | { readonly key: string }
  | { readonly extension: string; readonly fingerprint: string };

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
const recurrenceNumber = /:recurrence:(\d+)$/;
const seenTime = z.iso.datetime({ offset: true });
const RunTracker = z.object({ tracker: z.string().min(1) });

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
      family: { key: `${extension}:${item.upstreamId}` },
      lookup: `key:${extension}:${item.upstreamId}`,
    };
  return {
    family: { extension, fingerprint: seen.fingerprint },
    lookup: `fingerprint:${extension}:${seen.fingerprint}`,
  };
}

/**
 * Reads a family's runs, newest first: the runs its trigger key or fingerprint names, and every retry of them down the retry chain, since a retry copies the run's card under a trigger key of its own.
 * @param open The transaction.
 * @param family The trigger key, or the mount and fingerprint.
 * @param project The project whose runs count, or undefined on a mount several projects share.
 * @returns The runs.
 */
async function familyRuns(
  open: DatabaseTransaction,
  family: Family,
  project: ProjectId | undefined,
) {
  return open
    .withRecursive('family(id)', (creator) => {
      const named = creator
        .selectFrom('runs')
        .select('id')
        .where((where) =>
          'key' in family
            ? where.or([
                where('trigger_key', '=', family.key),
                sql<boolean>`starts_with(trigger_key, ${`${family.key}:recurrence:`})`,
              ])
            : where.and([
                sql<boolean>`input->'item'->>'fingerprint' = ${family.fingerprint}`,
                sql<boolean>`starts_with(trigger_key, ${`${family.extension}:`})`,
              ]),
        );
      const roots = project === undefined ? named : named.where('project_id', '=', project);
      return roots.union(
        creator
          .selectFrom('runs')
          .innerJoin('family', 'family.id', 'runs.retry_of')
          .select('runs.id'),
      );
    })
    .selectFrom('runs')
    .select(['id', 'status', 'ticket', 'settings', 'trigger_key'])
    .where('id', 'in', (creator) => creator.selectFrom('family').select('family.id'))
    .orderBy('created_at', 'desc')
    .execute();
}

/**
 * Reads the run that last fixed a card: the newest run of its family, when that run succeeded after waiting for its fix to deploy; the next recurrence's number comes with it, one past the highest the family used, so its trigger key stays unique.
 * @param open The transaction.
 * @param family The card's trigger key, or the mount and fingerprint of its sightings.
 * @param project The project whose runs count, or undefined on a mount several projects share, where the project that ran the card keeps it.
 * @returns The fixed run and the next recurrence's number, or undefined when the card has no such run.
 */
async function fixedRunOf(
  open: DatabaseTransaction,
  family: Family,
  project: ProjectId | undefined,
): Promise<{ readonly fixed: FixedRun; readonly n: number } | undefined> {
  const runs = await familyRuns(open, family, project);
  const latest = runs[0];
  if (latest?.status !== 'succeeded') return undefined;
  const waits = await open
    .selectFrom('steps')
    .select('input')
    .where('run_id', '=', latest.id)
    .where('kind', '=', 'wait')
    .orderBy('seq', 'desc')
    .execute();
  const watch = waits.map((wait) => DeployWatch.safeParse(wait.input)).find((read) => read.success);
  if (watch === undefined || !watch.success) return undefined;
  const tracker = RunTracker.safeParse(latest.settings);
  const extension = tracker.success ? tracker.data.tracker : 'none';
  const card =
    extension === 'none' || latest.ticket === null
      ? undefined
      : { extension, target: latest.ticket };
  const used = runs.map((run) => Number(recurrenceNumber.exec(run.trigger_key)?.[1] ?? 0));
  return {
    fixed: { id: runId.parse(latest.id), card, watch: watch.data },
    n: Math.max(0, ...used) + 1,
  };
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
    if (held === undefined)
      return { kind: 'unplaced', reason: `the forge cannot tell whether ${build} holds the fix` };
    if (!held) return { kind: 'lacks' };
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
    const fixes = new Map<string, Awaited<ReturnType<typeof fixedRunOf>>>();
    for (const [lookup, family] of families)
      fixes.set(lookup, await fixedRunOf(open, family, feed.project));
    return ok(fixes);
  });
  if (!found.ok) return found;
  const page: Asking = { ...asking, placements: new Map(), asked: 0 };
  const sightings = new Map<string, Sighting>();
  for (const { item, fields } of seen) {
    const fix = found.value.get(familyOf(feed.extension, item, fields).lookup);
    if (fix === undefined) continue;
    const verdict = await judge(fields, fix.fixed.watch, page);
    if (verdict.kind === 'undecided') return ok(undefined);
    sightings.set(
      sightingKey(item),
      verdict.kind === 'holds'
        ? { kind: 'recurred', fixed: fix.fixed, n: fix.n }
        : {
            kind: 'told',
            fixed: fix.fixed,
            text: toldText(verdict, fields, fix.fixed.watch.commit),
            reason:
              verdict.kind === 'unplaced'
                ? verdict.reason
                : 'the build seen does not hold the fix yet',
          },
    );
  }
  return ok(sightings);
}

/**
 * Tells the fixed card why a sighting starts no run, at most once a day: the day's comment slot is owed only when nothing was owed there yet.
 * @param open The page's transaction.
 * @param sighting The sighting that starts no run.
 * @param now The time, whose UTC day names the slot.
 * @returns Once the comment is owed, or nothing when the card writes back nowhere or was told today.
 */
export async function tell(
  open: DatabaseTransaction,
  sighting: Extract<Sighting, { readonly kind: 'told' }>,
  now: Date,
): Promise<void> {
  const card = sighting.fixed.card;
  if (card === undefined) return;
  const slot = `comment:recurrence:${now.toISOString().slice(0, 10)}`;
  const told = await open
    .selectFrom('owed_writes')
    .select('id')
    .where('extension', '=', card.extension)
    .where('target', '=', card.target)
    .where('slot', '=', slot)
    .executeTakeFirst();
  if (told !== undefined) return;
  await owe(open, { ...card, slot, desired: sighting.text, runId: sighting.fixed.id });
}
