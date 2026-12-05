import {
  inBackground,
  ok,
  runId,
  type FleetRelease,
  type Forge,
  type ProviderError,
  type ReleasePlacement,
  type Releases,
  type Result,
} from '@edgar/core';
import { transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { z } from 'zod';
import { sendSignal } from '../store/signals';
import { boundsOf, mayStart, releaseChecks } from './due';
import { faultOf, troubled, type WatchFailure, type WatchFault } from './faults';
import { PullWatch, waitingRuns } from './pulls';

/** The signal a run waits on until its merged fix runs in an environment, or the wait is overdue. */
export const deploySignal = 'deploy.live';

const sha = z.string().regex(/^[0-9a-f]{40}$/);

/** A commit a fleet runs: a full sha, or the short id its deployer recorded. */
const build = z.string().regex(/^[0-9a-f]{7,40}$/);

/** The input of a step that waits on `deploy.live`: the releases mount and the service and environment it asks about, the forge mount and repository that compare commits, the merged commit, and when the wait is overdue. */
export const DeployWatch = z.strictObject({
  releases: z.string().min(1).max(63),
  service: z.string().min(1).max(100),
  environment: z.string().min(1).max(40),
  forge: z.string().min(1).max(63),
  repository: PullWatch.shape.repository,
  commit: sha,
  deadline: z.iso.datetime(),
});
/** What a deploy wait watches. */
export type DeployWatch = z.infer<typeof DeployWatch>;

/** Where a project's merged fixes run now: its releases mount and the service and environment it asks about. */
export type DeployTarget = Pick<DeployWatch, 'releases' | 'service' | 'environment'>;

/** What a deploy wait hears: live, with the fleets running a build that holds the fix, or overdue once the deadline passed without it. */
export const DeployHeard = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('live'),
    environment: z.string().min(1).max(40),
    fleets: z
      .array(
        z.strictObject({
          fleet: z.string().min(1),
          commit: build,
          deployedAt: z.iso.datetime({ offset: true }),
        }),
      )
      .min(1),
  }),
  z.strictObject({ outcome: z.literal('overdue'), environment: z.string().min(1).max(40) }),
]);

/** What one deploy watch pass did: waits read, runs told their fix is live or overdue, and the runs whose read or send failed, with why. */
export interface DeployTally {
  readonly checked: number;
  readonly live: number;
  readonly overdue: number;
  readonly failed: number;
  readonly failures: readonly WatchFailure[];
}

/** The releases and forges by mount id, the release that sends, the stop signal, how many waiting runs one pass claims, the clock, the compare answers already known, kept across passes since whether one commit holds another never changes, and each project's current releases target by project name. */
export interface DeployOptions {
  readonly releases: ReadonlyMap<string, Releases>;
  readonly forges: ReadonlyMap<string, Forge>;
  readonly release: string;
  readonly signal: AbortSignal;
  readonly limit: number;
  readonly now: () => Date;
  readonly held: Map<string, boolean>;
  /** Each project's releases target as its configuration names it now, by project name; a waiting run is judged against it, so a project that moves its target moves the runs already waiting, and a project missing here keeps the target stored at the merge. */
  readonly targets?: ReadonlyMap<string, DeployTarget>;
  /** How long after a check a run is due again, in seconds; 60 unless set. */
  readonly checkSeconds?: number;
  /** How long one check may take, in seconds, for the lease on a claimed batch; 15 unless set. */
  readonly checkBudgetSeconds?: number;
}

/** Where a watched fix stands: running on every fleet, past its deadline without that, or still to wait for. */
type Verdict =
  | { readonly kind: 'live'; readonly fleets: readonly FleetRelease[] }
  | { readonly kind: 'overdue' }
  | { readonly kind: 'waiting' };

/** The placements asked in one pass, by releases mount, service and environment. */
type Placements = Map<string, Promise<Result<ReleasePlacement, ProviderError>>>;

const heldLimit = 10_000;

/**
 * Asks the forge whether a build holds the fix, once per build, since the answer never changes.
 * @param forge The forge.
 * @param watch The watch.
 * @param build The commit a fleet runs.
 * @param options The known answers and the stop signal.
 * @returns Whether it holds the fix, the forge's failure, or undefined when the forge cannot compare commits.
 */
export async function holds(
  forge: Forge,
  watch: Pick<DeployWatch, 'repository' | 'commit'>,
  build: string,
  options: Pick<DeployOptions, 'held' | 'signal'>,
): Promise<Result<boolean, ProviderError> | undefined> {
  const key = `${watch.repository}:${watch.commit}:${build}`;
  const known = options.held.get(key);
  if (known !== undefined) return ok(known);
  if (forge.contains === undefined) return undefined;
  const answer = await forge.contains(watch.repository, watch.commit, build, options.signal);
  if (!answer.ok) return answer;
  if (options.held.size >= heldLimit) options.held.clear();
  options.held.set(key, answer.value);
  return answer;
}

/**
 * Reads whether every fleet runs a build that holds the fix; a fleet the forge cannot judge is a failure, and a placement on no fleet is not live.
 * @param watch The watch.
 * @param options The releases, forges and known answers.
 * @param placements The placements already asked in this pass.
 * @returns Live with the fleets, not live, or the fault.
 */
async function live(
  watch: DeployWatch,
  options: DeployOptions,
  placements: Placements,
): Promise<{ readonly fleets: readonly FleetRelease[] } | 'not_live' | WatchFault> {
  const releases = options.releases.get(watch.releases);
  if (releases === undefined) return faultOf('releases_unmounted');
  const forge = options.forges.get(watch.forge);
  if (forge === undefined) return faultOf('forge_unmounted');
  const key = `${watch.releases}:${watch.service}:${watch.environment}`;
  const target = { service: watch.service, environment: watch.environment };
  const asked = placements.get(key) ?? releases.running(target, options.signal);
  placements.set(key, asked);
  const placement = await asked;
  if (!placement.ok) return faultOf('placement', placement.error);
  if (placement.value.kind !== 'placed' || placement.value.fleets.length === 0) return 'not_live';
  for (const fleet of placement.value.fleets) {
    const held = await holds(forge, watch, fleet.commit, options);
    if (held === undefined) return faultOf('contains');
    if (!held.ok) return faultOf('contains', held.error);
    if (!held.value) return 'not_live';
  }
  return { fleets: placement.value.fleets };
}

/**
 * Judges one watched fix: live once every fleet runs a build that holds it, overdue once its deadline passed without that, even when the provider cannot tell, and failed before the deadline when it cannot.
 * @param watch The watch.
 * @param options The releases, forges, clock and known answers.
 * @param placements The placements already asked in this pass, so each target is asked once.
 * @returns The verdict, or the fault.
 */
export async function judged(
  watch: DeployWatch,
  options: DeployOptions,
  placements: Placements,
): Promise<Verdict | WatchFault> {
  const found = await live(watch, options, placements);
  if (typeof found === 'object' && 'fleets' in found) return { kind: 'live', fleets: found.fleets };
  if (options.now().getTime() >= Date.parse(watch.deadline)) return { kind: 'overdue' };
  return found === 'not_live' ? { kind: 'waiting' } : found;
}

/**
 * Judges one waiting run against its project's current releases target, or the stored one when the project names none, and tells it, once per commit and environment, that its fix is live or overdue.
 * @param database The typed database.
 * @param row The waiting run, its project's name and its step input.
 * @param options The releases, forges, release and clock.
 * @param placements The placements already asked in this pass.
 * @returns The verdict's kind once sent, waiting, or the fault when the input, a read or the send failed.
 */
async function watchOne(
  database: Database,
  row: { readonly runId: string; readonly project: string; readonly input: unknown },
  options: DeployOptions,
  placements: Placements,
): Promise<'live' | 'overdue' | 'waiting' | WatchFault> {
  const stored = DeployWatch.safeParse(row.input);
  if (!stored.success) return faultOf('input');
  const watch = { ...stored.data, ...options.targets?.get(row.project) };
  const verdict = await judged(watch, options, placements);
  if (verdict.kind === 'failed') return verdict;
  if (verdict.kind === 'waiting') return 'waiting';
  const { commit, environment } = watch;
  const payload =
    verdict.kind === 'live'
      ? {
          outcome: verdict.kind,
          environment,
          fleets: verdict.fleets.map(({ fleet, commit, deployedAt }) => ({
            fleet,
            commit,
            deployedAt,
          })),
        }
      : { outcome: verdict.kind, environment };
  if (!DeployHeard.safeParse(payload).success) return faultOf('payload');
  const sent = await transaction(database, (open) =>
    sendSignal(open, {
      runId: runId.parse(row.runId),
      name: deploySignal,
      dedupeKey: `${commit}:${environment}:${verdict.kind}`,
      payload,
      sender: { kind: 'engine', id: 'deploys' },
      release: options.release,
    }),
  );
  return sent.ok ? verdict.kind : faultOf('send', sent.error);
}

/**
 * One deploy watch pass, whose provider and forge calls are background work: each run waiting on `deploy.live` whose check is due is claimed under a lease, so one worker checks it per interval however many workers watch, the pass starting no check that could outlive the lease, and a run it did not check, or whose check a shutdown cut off, which counts as no failure, due again at once, and is told once when its merged fix runs on every fleet of its environment, or when its wait is overdue; the provider is asked once per service and environment in a pass.
 * @param database The typed database.
 * @param options The releases, forges, release, stop signal, pass size, clock, known answers, check interval and check budget.
 * @returns The tally, or the database failure of the claim or of giving unchecked runs back.
 */
export async function watchDeploys(
  database: Database,
  options: DeployOptions,
): Promise<Result<DeployTally, DatabaseFailure>> {
  const bounds = boundsOf(options);
  const startedAt = Date.now();
  const rows = await waitingRuns(database, deploySignal, bounds);
  if (!rows.ok) return rows;
  const tally = { checked: 0, live: 0, overdue: 0 };
  const failures: WatchFailure[] = [];
  const placements: Placements = new Map();
  const quiet = { ...options, signal: inBackground(options.signal) };
  const after = { release: options.release, seconds: bounds.seconds };
  const unchecked: string[] = [];
  for (const row of rows.value) {
    if (options.signal.aborted || !mayStart(bounds, startedAt, Date.now())) {
      unchecked.push(row.runId);
      continue;
    }
    const outcome = await watchOne(database, row, quiet, placements);
    const fault = typeof outcome === 'object' ? outcome : undefined;
    if (fault !== undefined && options.signal.aborted) {
      unchecked.push(row.runId);
      continue;
    }
    tally.checked += 1;
    if (fault !== undefined) failures.push({ ...fault, runId: row.runId });
    else if (outcome !== 'waiting' && typeof outcome === 'string') tally[outcome] += 1;
    const kept = await troubled(database, row.runId, 'deploy', fault, after);
    if (kept !== undefined) failures.push({ ...kept, runId: row.runId });
  }
  const released = await releaseChecks(database, unchecked);
  if (!released.ok) return released;
  const failed = new Set(failures.map((failure) => failure.runId)).size;
  return ok({ ...tally, failed, failures });
}
