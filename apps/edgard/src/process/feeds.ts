import { forgeProblems, settingsProblems, type Project } from '@edgar/configuration';
import {
  err,
  fromPromise,
  ok,
  problem,
  projectId,
  type Channel,
  type EvidenceProvider,
  type ExtensionMount,
  type Feeder,
  type Forge,
  type LogSource,
  type MountContext,
  type MountedTool,
  type Notifier,
  type Problem,
  type Problems,
  type Releases,
  type Schedule,
  type SlotEnvironment,
  type Result,
  type Tracker,
  type CallFailure,
} from '@edgar/core';
import { transaction, type Database, type DatabaseFailure } from '@edgar/database';
import {
  builtInOwedTarget,
  linkHostsOf,
  publicFeeder,
  publicForge,
  publicTracker,
  scrubberOf,
  syncFeeds,
  trackerTarget,
  type FeedSync,
  type OwedTarget,
  type SkipNote,
  type OwedWrite,
  type PollOptions,
  type PollTally,
  type KeySource,
  type ProjectFeeders,
  type Scrubber,
  type WatchFailure,
} from '@edgar/engine';
import { setTimeout as sleep } from 'node:timers/promises';
import { errors } from '../error';
import type { Logger } from './logger';
import { syncProjects } from './projects';

/** What the feeds of a worker read from and write back to: the feeders by mount, the extension kind of every mount, the owed-write target with the private trackers, the forges whose pull requests it watches, the releases its projects' merged fixes wait on, the evidence providers a pull request's body shows, the notifiers that post notices for people by mount id in mount order, the first one's threads carrying a question's updates, the channel that hears their replies, the filing of the first tracker Edgar feeds from that files cards, which chat asks go to, the log sources the `[[investigate]]` entries read, every tracker built, and the schedules of the mounts that have one, by mount id. */
export interface Sources {
  readonly feeders: PollOptions['feeders'];
  readonly kinds: ReadonlyMap<string, string>;
  readonly forges: ReadonlyMap<string, Forge>;
  readonly forgeKinds: ReadonlyMap<string, string>;
  readonly releases: ReadonlyMap<string, Releases>;
  readonly evidence: ReadonlyMap<string, EvidenceProvider>;
  readonly environments: ReadonlyMap<string, SlotEnvironment>;
  readonly owed: OwedTarget;
  readonly refused: readonly string[];
  readonly notifiers: ReadonlyMap<string, Notifier>;
  readonly channel: Channel | undefined;
  readonly file: NonNullable<Tracker['file']> | undefined;
  readonly logs: ReadonlyMap<string, LogSource>;
  readonly trackers: ReadonlyMap<string, Tracker>;
  readonly schedules: ReadonlyMap<string, Schedule>;
  readonly tools: readonly MountedTool[];
}

/** The bounds of each poll tick and of the runs it starts; a run's money cap comes from `[limits] run_usd`. */
export const pollBounds = {
  deadlineSeconds: 86_400,
  timeoutSeconds: 30,
  maxPages: 5,
} as const satisfies Pick<PollOptions, 'deadlineSeconds' | 'timeoutSeconds' | 'maxPages'>;

/** How long the poll loop sleeps when no feed is due or a tick failed. */
const idleMilliseconds = 5_000;

/** How long the pull watch sleeps between passes; a merge is seen within a minute. */
const watchMilliseconds = 60_000;

/**
 * The failure of a status or labels write to a mount Edgar feeds from: that tracker's board belongs to the team, so Edgar never relabels its cards, and moves them only when their feeder sets `statuses`.
 * @param write The refused write.
 * @returns A permanent, unsent failure naming its mount and slot.
 */
function teamOwned(write: OwedWrite): CallFailure {
  const found = problem(errors, 'error_owed_team_tracker', {
    mount: write.extension,
    slot: write.slot,
  });
  return { ...found, retry: 'permanent', progress: 'not_sent' };
}

/**
 * Tells the writes Edgar makes on a mount it feeds from: comments and its seen reaction, which only talk on the run's own item, whose id every flow takes from the run input, the assignee, which only ever takes a card a team member asked Edgar to work on (a move that hands the run's own card to the member it waits on, or back to Edgar, rides on the status write and passes only where status writes do), a group of Edgar's own labels, which says who the card waits on and which stage runs and never touches the team's labels, and a new card, which an `[[investigate]]` entry files and which touches no card a person wrote.
 * @param write The owed write.
 * @returns True for a comment, the seen reaction, the assignee, a group of Edgar's labels or a new card.
 */
function conversational(write: OwedWrite): boolean {
  const slot = write.slot;
  return (
    slot.startsWith('comment:') ||
    slot.startsWith('labels:') ||
    slot === 'reaction:seen' ||
    slot === 'assignee' ||
    slot === 'file'
  );
}

/**
 * Routes an owed write to the private tracker of its mount; on a mount Edgar feeds from, only comments, the seen reaction, the assignee, a new card and, on a mount whose feeder sets `statuses`, the status go to its tracker and every other write is refused; any other write goes to the built-in target.
 * shortcut: the status gate is per mount: a mount whose feeder sets `statuses` takes status writes, and so does the tracker of a feeder that sets them, for the cards it files there; the owe port owes a filed card's status by the project's feeder of the tracker's mount too, which passes here only when that feeder sets `statuses`; gate per card if a team tracker ever needs filed cards moved while its own cards are not.
 * @param trackers The private trackers by mount id.
 * @param conversations The trackers of the mounts Edgar feeds from, by mount id.
 * @param moves The mounts Edgar feeds from whose feeder lets Edgar move its cards.
 * @param noted Tells a write's run why the write left part of it undone, such as an assignee the tracker has no account for.
 * @param kinds The extension of each mount, which scopes the id of each comment Edgar writes.
 * @returns The owed-write target the engine drains through.
 */
export function owedTarget(
  trackers: ReadonlyMap<string, Tracker>,
  conversations: ReadonlyMap<string, Tracker> = new Map(),
  moves: ReadonlySet<string> = new Set(),
  noted?: SkipNote,
  kinds: ReadonlyMap<string, string> = new Map(),
): OwedTarget {
  const tracked = trackerTarget(trackers, noted, kinds);
  const talked = trackerTarget(conversations, noted, kinds);
  const pick = (write: OwedWrite): OwedTarget | undefined => {
    if (trackers.has(write.extension)) return tracked;
    if (!conversations.has(write.extension)) return builtInOwedTarget;
    const moved = write.slot === 'status' && moves.has(write.extension);
    return conversational(write) || moved ? talked : undefined;
  };
  return {
    find: async (write, signal) => pick(write)?.find(write, signal) ?? err(teamOwned(write)),
    own: (write) => pick(write)?.own?.(write),
    write: async (write, signal) => pick(write)?.write(write, signal) ?? err(teamOwned(write)),
  };
}

/**
 * Gives Edgar's own failures only to the mounts of the built-in edgar-self extension; any other mount gets none.
 * @param mounts The mounted extensions.
 * @param source Builds the failure source of one mount.
 * @returns The host's failures port.
 */
export function ownFailures(
  mounts: readonly ExtensionMount[],
  source: (mountId: string) => LogSource,
): (mountId: string) => LogSource | undefined {
  const own = new Set(
    mounts.filter((mount) => mount.definition.name === 'edgar-self').map((mount) => mount.mountId),
  );
  return (mountId) => (own.has(mountId) ? source(mountId) : undefined);
}

/**
 * Finds the feeders that trust their items but read from a mount with no logs slot and no machine-written feeder, where every item is written by a person.
 * @param mounts The mounted extensions.
 * @param projects The workspace's projects.
 * @param feeders The built feeders by mount id.
 * @returns One problem per such feeder.
 */
function misplacedTrust(
  mounts: readonly ExtensionMount[],
  projects: readonly Project[],
  feeders: ReadonlyMap<string, { readonly feeder: Feeder }>,
): readonly Problem[] {
  const machine = new Set([
    ...mounts.filter((mount) => mount.logs !== undefined).map((mount) => mount.mountId),
    ...[...feeders].flatMap(([mount, built]) => (built.feeder.machine === true ? [mount] : [])),
  ]);
  return projects
    .flatMap((project) => project.file.feeders)
    .filter((entry) => entry.trust === 'team' && !machine.has(entry.mount))
    .map((entry) =>
      problem(errors, 'error_feeder_trust_needs_logs', { feeder: entry.name, mount: entry.mount }),
    );
}

/**
 * Builds the releases of each mount a project's `[releases]` names, so a merged fix can wait to run; a named mount with no releases capability is refused.
 * @param mounts The mounted extensions.
 * @param context The host context the capabilities are built with.
 * @param projects The workspace's projects.
 * @returns The releases by mount id, or one problem per mount that cannot give them.
 */
function releasesOf(
  mounts: readonly ExtensionMount[],
  context: MountContext,
  projects: readonly Project[],
): Result<ReadonlyMap<string, Releases>, Problem[]> {
  const releases = new Map<string, Releases>();
  const problems: Problem[] = [];
  for (const project of projects) {
    const named = project.file.releases?.mount;
    if (named === undefined || releases.has(named)) continue;
    const built = mounts.find((mount) => mount.mountId === named)?.releases?.(context);
    if (built?.ok === true) releases.set(named, built.value);
    else
      problems.push(
        built?.ok === false
          ? built.error
          : problem(errors, 'error_releases_unmounted', {
              project: project.file.project.name,
              mount: named,
            }),
      );
  }
  return problems.length > 0 ? err(problems) : ok(releases);
}

/**
 * Builds the slot environment of each project whose `[slot_environment]` names a mount; a named mount with no slot environment is refused.
 * @param mounts The mounted extensions.
 * @param context The host context the capabilities are built with.
 * @param projects The workspace's projects.
 * @returns The slot environments by project name, and one problem per project that cannot have one.
 */
function environmentsOf(
  mounts: readonly ExtensionMount[],
  context: MountContext,
  projects: readonly Project[],
): { readonly environments: ReadonlyMap<string, SlotEnvironment>; readonly problems: Problem[] } {
  const environments = new Map<string, SlotEnvironment>();
  const problems: Problem[] = [];
  for (const project of projects) {
    const named = project.file.slot_environment?.mount;
    if (named === undefined) continue;
    const built = mounts.find((mount) => mount.mountId === named)?.slotEnvironment?.(context);
    const name = project.file.project.name;
    if (built?.ok === true) environments.set(name, built.value);
    else
      problems.push(
        built?.ok === false
          ? built.error
          : problem(errors, 'error_slot_environment_unmounted', { project: name, mount: named }),
      );
  }
  return { environments, problems };
}

/**
 * Builds what the projects name by mount: the releases each `[releases]` names, and the slot environment each `[slot_environment]` names.
 * @param mounts The mounted extensions.
 * @param context The host context the capabilities are built with.
 * @param projects The workspace's projects.
 * @returns The releases by mount id, the slot environments by project name, and the problems of the ones that cannot be built.
 */
function projectedOf(
  mounts: readonly ExtensionMount[],
  context: MountContext,
  projects: readonly Project[],
) {
  const releases = releasesOf(mounts, context, projects);
  const stacks = environmentsOf(mounts, context, projects);
  return {
    releases: releases.ok ? releases.value : new Map<string, Releases>(),
    environments: stacks.environments,
    problems: [...(releases.ok ? [] : releases.error), ...stacks.problems],
  };
}

/**
 * Sorts the mounts the projects' feeders name: the mounts they read, the trackers they or an `[[investigate]]` entry name, the mounts whose cards a feeder moves, and the trackers feeders name that are refused as team trackers, read by a feeder that moves no card there.
 * @param projects The workspace's projects.
 * @returns The four sets of mount ids.
 */
function feederMounts(projects: readonly Project[]): {
  readonly read: ReadonlySet<string>;
  readonly named: ReadonlySet<string>;
  readonly moves: ReadonlySet<string>;
  readonly refused: readonly string[];
} {
  const entries = projects.flatMap((project) => project.file.feeders);
  const read = new Set(entries.map((entry) => entry.mount));
  const named = new Set(entries.map((entry) => entry.tracker).filter((mount) => mount !== 'none'));
  const moving = entries.filter((entry) => entry.statuses !== undefined);
  const own = new Set(moving.map((entry) => entry.mount));
  const boards = moving.map((entry) => entry.tracker).filter((mount) => mount !== 'none');
  const moves = new Set([...own, ...boards]);
  const refused = [...named].filter((mount) => read.has(mount) && !own.has(mount));
  const filed = projects.flatMap((project) =>
    project.file.investigate.map((entry) => entry.tracker),
  );
  return { read, named: new Set([...named, ...filed]), moves, refused };
}

/**
 * Builds the feeder of each mount a project reads and the tracker of each mount a project or a feeder writes to; on a mount that is also a forge, a comment the tracker posts and a note the feeder closes a finding with go through that forge's scrubber, as the forge's own writes do.
 * @param mounts The mounted extensions.
 * @param context The host context the capabilities are built with.
 * @param feeding The mounts the feeders read and the trackers they name.
 * @param feeding.read The mounts the feeders read.
 * @param feeding.named The trackers the feeders and the `[[investigate]]` entries name.
 * @param scrubbers The scrubbers of the forge mounts, by mount id.
 * @returns The feeders, the trackers, those of the mounts a feeder reads apart, and every one that failed to build.
 */
function itemPortsOf(
  mounts: readonly ExtensionMount[],
  context: MountContext,
  { read, named }: { readonly read: ReadonlySet<string>; readonly named: ReadonlySet<string> },
  scrubbers: ReadonlyMap<string, Scrubber>,
) {
  const feeders = new Map<string, { readonly feeder: Feeder; readonly kind: string }>();
  const trackers = new Map<string, Tracker>();
  const conversations = new Map<string, Tracker>();
  const problems: Problem[] = [];
  for (const mount of mounts) {
    const scrubber = scrubbers.get(mount.mountId);
    const feeder = read.has(mount.mountId) ? mount.feeder?.(context) : undefined;
    if (feeder?.ok === true) {
      const built = scrubber === undefined ? feeder.value : publicFeeder(feeder.value, scrubber);
      feeders.set(mount.mountId, { feeder: built, kind: mount.definition.name });
    }
    if (feeder?.ok === false) problems.push(feeder.error);
    const writes = named.has(mount.mountId) || feeder?.ok === true;
    const tracker = writes ? mount.tracker?.(context) : undefined;
    if (tracker?.ok === true)
      (read.has(mount.mountId) ? conversations : trackers).set(
        mount.mountId,
        scrubber === undefined ? tracker.value : publicTracker(tracker.value, scrubber),
      );
    if (tracker?.ok === false) problems.push(tracker.error);
  }
  return { feeders, trackers, conversations, problems };
}

/**
 * Builds the feeders the projects read from and the trackers they write back to; every mount a feeder reads gets its tracker for comments and the seen reaction on the run's own item, so a question or a reply lands where the person can answer, and the card's status when its feeder sets `statuses`; a tracker that is also some feeder's mount, and that no feeder lets Edgar move, is a team tracker, listed as refused, whose status and labels Edgar never writes; "none" writes nowhere. A repository whose forge mount cannot be picked fails the sources, so a second forge never breaks runs only once they start.
 * Every mount with a notifier posts every notice, each from its own outbox row; only the first one, in mount order, posts a question's updates, into the thread its question's post opened.
 * shortcut: one channel per workspace, the first mount that offers one, a mount whose settings leave listening off offering none; route replies by mount when a workspace mounts two.
 * @param mounts The mounted extensions.
 * @param context The host context the capabilities are built with.
 * @param projects The workspace's projects.
 * @param noted Tells a write's run why the write left part of it undone.
 * @returns The sources, or every capability that failed to build.
 */
export function sourcesOf(
  mounts: readonly ExtensionMount[],
  context: MountContext,
  projects: readonly Project[],
  noted?: SkipNote,
): Result<Sources, Problems> {
  const { moves, refused, ...feeding } = feederMounts(projects);
  const built = forgesOf(mounts, context);
  const ported = itemPortsOf(mounts, context, feeding, built.scrubbers);
  const { feeders, trackers, conversations, ...fed } = ported;
  const shown = evidenceOf(mounts, context);
  const projected = projectedOf(mounts, context, projects);
  const sourced = logsOf(mounts, context, projects);
  const { notifiers, channel, ...heard } = noticesOf(mounts, context);
  const timed = schedulesOf(mounts, context);
  const offered = toolsOf(mounts, context);
  const parts = [built, shown, sourced, heard, projected, timed, offered, fed];
  const problems: Problem[] = parts.flatMap((part) => part.problems);
  problems.push(
    ...misplacedTrust(mounts, projects, feeders),
    ...forgeProblems(projects, [...built.forges.keys()]),
    ...settingsProblems(projects, mounts),
  );
  if (problems.length > 0) return err(problems);
  const kinds = new Map(mounts.map((mount) => [mount.mountId, mount.definition.name]));
  return ok({
    feeders,
    kinds,
    forges: built.forges,
    forgeKinds: built.kinds,
    releases: projected.releases,
    evidence: shown.evidence,
    environments: projected.environments,
    owed: owedTarget(trackers, conversations, moves, noted, kinds),
    refused,
    notifiers,
    channel,
    file: [...conversations.values()].find((tracker) => tracker.file !== undefined)?.file,
    logs: sourced.logs,
    trackers: new Map([...trackers, ...conversations]),
    schedules: timed.schedules,
    tools: offered.tools,
  });
}

/**
 * Builds the notifier of every mount that has one, by mount id in mount order, and the channel of the first mount that offers one; a mount whose settings leave listening off offers none.
 * @param mounts The mounts.
 * @param context What a mount is built from.
 * @returns The notifiers, the channel, and the problems of the ones that failed to build.
 */
function noticesOf(mounts: readonly ExtensionMount[], context: MountContext) {
  const notifiers = new Map<string, Notifier>();
  const problems: Problem[] = [];
  let channel: Channel | undefined;
  for (const mount of mounts) {
    const posts = mount.notifier?.(context);
    if (posts?.ok === true) notifiers.set(mount.mountId, posts.value);
    if (posts?.ok === false) problems.push(posts.error);
    const hears = channel === undefined ? mount.channel?.(context) : undefined;
    if (hears?.ok === true) channel = hears.value;
    if (hears?.ok === false) problems.push(hears.error);
  }
  return { notifiers, channel, problems };
}

/**
 * Builds each mount's evidence provider by mount id, in mount order, which is the order their sections take in a pull request's body.
 * @param mounts The mounts.
 * @param context What a mount is built from.
 * @returns The providers, and the problems of the ones that failed to build.
 */
function evidenceOf(mounts: readonly ExtensionMount[], context: MountContext) {
  const evidence = new Map<string, EvidenceProvider>();
  const problems: Problem[] = [];
  for (const mount of mounts) {
    const built = mount.evidence?.(context);
    if (built?.ok === true) evidence.set(mount.mountId, built.value);
    if (built?.ok === false) problems.push(built.error);
  }
  return { evidence, problems };
}

/**
 * Builds the schedule of each mount that has one, by mount id.
 * @param mounts The mounts.
 * @param context What a mount is built from.
 * @returns The schedules, and the problems of the ones that failed to build.
 */
function schedulesOf(mounts: readonly ExtensionMount[], context: MountContext) {
  const schedules = new Map<string, Schedule>();
  const problems: Problem[] = [];
  for (const mount of mounts) {
    const built = mount.schedule?.(context);
    if (built?.ok === true) schedules.set(mount.mountId, built.value);
    if (built?.ok === false) problems.push(built.error);
  }
  return { schedules, problems };
}

/**
 * Builds the tools every mount offers agents, in mount order, each named after its mount.
 * @param mounts The mounts.
 * @param context What a mount is built from.
 * @returns The tools, and the problems of the mounts whose tools failed to build.
 */
function toolsOf(mounts: readonly ExtensionMount[], context: MountContext) {
  const built = mounts.flatMap((mount) => mount.tools?.(context) ?? []);
  return {
    tools: built.flatMap((tools) => (tools.ok ? tools.value : [])),
    problems: built.flatMap((tools) => (tools.ok ? [] : [tools.error])),
  };
}

/**
 * Builds the log source of each mount an `[[investigate]]` entry reads, by mount id; a mount with no logs slot is left out, and its windows stop at their first step.
 * @param mounts The mounts.
 * @param context What a mount is built from.
 * @param projects The workspace's projects.
 * @returns The log sources, and the problems of the ones that failed to build.
 */
function logsOf(
  mounts: readonly ExtensionMount[],
  context: MountContext,
  projects: readonly Project[],
) {
  const read = new Set(
    projects.flatMap((project) => project.file.investigate.map((entry) => entry.source)),
  );
  const logs = new Map<string, LogSource>();
  const problems: Problem[] = [];
  for (const mount of mounts) {
    const source = read.has(mount.mountId) ? mount.logs?.(context) : undefined;
    if (source?.ok === true) logs.set(mount.mountId, source.value);
    if (source?.ok === false) problems.push(source.error);
  }
  return { logs, problems };
}

/**
 * Lists how the trackers of every mount but one tell their cards' key prefixes, which no build asks: each is asked only when a write first needs it. A tracker that cannot be built gives none here; its own build reports why where the workspace needs it.
 * @param mounts The mounts.
 * @param context What a mount is built from; a capability is built once per context, so this is the tracker the workspace writes through.
 * @param to The mount whose own tracker is left out.
 * @returns The lookups.
 */
function keySources(
  mounts: readonly ExtensionMount[],
  context: MountContext,
  to: string,
): readonly KeySource[] {
  return mounts.flatMap((mount) => {
    if (mount.mountId === to) return [];
    const tracker = mount.tracker?.(context);
    const prefixes = tracker?.ok === true ? tracker.value.keyPrefixes : undefined;
    return prefixes === undefined ? [] : [prefixes];
  });
}

/**
 * Builds each mount's forge by mount id, with the extension each comes from, which says how a forge author's id maps to a person, and the scrubber of each: every text a forge posts to a repository not known to be private drops the tracker keys and the links of the workspace's other mounts first.
 * @param mounts The mounts.
 * @param context What a mount is built from.
 * @returns The forges, their scrubbers, their extensions, and the problems of the ones that failed to build.
 */
function forgesOf(mounts: readonly ExtensionMount[], context: MountContext) {
  const forges = new Map<string, Forge>();
  const scrubbers = new Map<string, Scrubber>();
  const kinds = new Map<string, string>();
  const problems: Problem[] = [];
  for (const mount of mounts) {
    const forge = mount.forge?.(context);
    if (forge?.ok === true) {
      const hosts = linkHostsOf(mounts, mount.mountId);
      const scrubber = scrubberOf(forge.value, hosts, keySources(mounts, context, mount.mountId));
      scrubbers.set(mount.mountId, scrubber);
      forges.set(mount.mountId, publicForge(forge.value, scrubber));
      kinds.set(mount.mountId, mount.definition.name);
    }
    if (forge?.ok === false) problems.push(forge.error);
  }
  return { forges, scrubbers, kinds, problems };
}

/**
 * Pairs each project that has feeders with its database row, found by slug.
 * @param database The worker's database.
 * @param projects The workspace's projects.
 * @returns The projects with their feeders and the names with no row, or the database failure.
 */
async function projectFeeders(
  database: Database,
  projects: readonly Project[],
): Promise<
  Result<
    { readonly found: readonly ProjectFeeders[]; readonly missing: readonly string[] },
    DatabaseFailure
  >
> {
  const fed = projects.filter((project) => project.file.feeders.length > 0);
  const names = fed.map((project) => project.file.project.name);
  if (names.length === 0) return ok({ found: [], missing: [] });
  const rows = await transaction(database, async (open) =>
    ok(
      await open
        .selectFrom('projects')
        .select(['id', 'slug'])
        .where('slug', 'in', names)
        .where('archived_at', 'is', null)
        .execute(),
    ),
  );
  if (!rows.ok) return rows;
  const ids = new Map(rows.value.map((row) => [row.slug, projectId.parse(row.id)]));
  const found = fed.flatMap((project) => {
    const id = ids.get(project.file.project.name);
    return id === undefined ? [] : [{ projectId: id, feeders: project.file.feeders }];
  });
  return ok({ found, missing: names.filter((name) => !ids.has(name)) });
}

/**
 * Lists the feeders a worker leaves unpolled because it does not run their workflow, such as card.to-pr on a worker without agent sessions; their items never start a run on it.
 * @param projects The workspace's projects.
 * @param workflows The names of the workflows this worker runs.
 * @returns Each such feeder as `<project>/<feeder>: <workflow>`.
 */
export function unservedFeeders(
  projects: readonly Project[],
  workflows: readonly string[],
): readonly string[] {
  const served = new Set(workflows);
  return projects.flatMap((project) =>
    project.file.feeders
      .filter((feeder) => !served.has(feeder.workflow))
      .map((feeder) => `${project.file.project.name}/${feeder.name}: ${feeder.workflow}`),
  );
}

/**
 * Lists the `[[investigate]]` entries a worker leaves unrun because it does not run the window workflows, as on a worker without agent sessions; their windows are never read on it.
 * @param projects The workspace's projects.
 * @param workflows The names of the workflows this worker runs.
 * @returns Each such entry as `<project>/investigate: <source>`.
 */
export function unservedWindows(
  projects: readonly Project[],
  workflows: readonly string[],
): readonly string[] {
  if (workflows.includes('window.investigate')) return [];
  return projects.flatMap((project) =>
    project.file.investigate.map(
      (entry) => `${project.file.project.name}/investigate: ${entry.source}`,
    ),
  );
}

/**
 * Makes the projects and then the feeds match the workspace at worker start; a project whose row could not be made is logged and skipped.
 * @param database The worker's database.
 * @param projects The workspace's projects.
 * @param logger Where the sync is logged.
 * @returns What changed, or the database failure.
 */
export async function syncProjectFeeds(
  database: Database,
  projects: readonly Project[],
  logger: Logger,
): Promise<Result<FeedSync, DatabaseFailure>> {
  const synced = await syncProjects(database, projects);
  if (!synced.ok) return synced;
  logger.log('info', 'projects synced', { ...synced.value });
  const paired = await projectFeeders(database, projects);
  if (!paired.ok) return paired;
  if (paired.value.missing.length > 0)
    logger.log('warn', 'feeders skipped', { projects: paired.value.missing });
  const fed = await transaction(database, async (open) =>
    ok(await syncFeeds(open, paired.value.found)),
  );
  if (fed.ok) logger.log('info', 'feeds synced', { ...fed.value });
  return fed;
}

/**
 * Polls feeds until the signal aborts: a tick that read a feed is followed at once by the next, and the loop sleeps when no feed was due or a tick failed; items of a shared mount that routed nowhere or by a label conflict, a mount held back for a forge's answer, and sightings that started no run while their fixed run writes back nowhere, get their own warnings.
 * @param tick One poll tick.
 * @param signal Stops the loop.
 * @param logger Where ticks and failures are logged.
 * @param idle How long to sleep, in milliseconds.
 * @returns Once the signal aborted.
 */
export async function pollLoop(
  tick: () => Promise<Result<PollTally | undefined, DatabaseFailure>>,
  signal: AbortSignal,
  logger: Logger,
  idle: number = idleMilliseconds,
): Promise<void> {
  while (!signal.aborted) {
    const polled = await tick();
    if (!polled.ok) logger.log('warn', 'feed poll failed', { code: polled.error.code });
    if (polled.ok && polled.value !== undefined) {
      const { routing, untold, held, ...tally } = polled.value;
      logger.log('info', 'feed polled', { ...tally });
      if (held !== undefined)
        logger.log('warn', 'feed held for commit lookup', { feed: tally.feed, ...held });
      if (routing !== undefined)
        logger.log('warn', 'items not routed by name', { feed: tally.feed, items: routing });
      if (untold !== undefined)
        logger.log('warn', 'sightings told to no card', { feed: tally.feed, sightings: untold });
    }
    if (!polled.ok || polled.value === undefined)
      await fromPromise(
        () => sleep(idle, undefined, { signal }),
        () => undefined,
      );
  }
}

/**
 * Warns for each run whose watch failure is new or failed at a new stage or with a new code, so a lasting failure is logged once, not every pass.
 * @param name What it watches, for the log line.
 * @param failures The runs this pass could not judge.
 * @param warned Each failing run's stage and code at the last pass.
 * @param logger Where the warnings go.
 * @returns Each failing run's stage and code, for the next pass.
 */
function warnChanged(
  name: string,
  failures: readonly WatchFailure[],
  warned: ReadonlyMap<string, string>,
  logger: Logger,
): ReadonlyMap<string, string> {
  const now = new Map(
    failures.map((failure) => [failure.runId, `${failure.stage} ${failure.code ?? ''}`]),
  );
  for (const failure of failures)
    if (warned.get(failure.runId) !== now.get(failure.runId))
      logger.log('warn', `${name} watch failed for a run`, failure);
  return now;
}

/**
 * Watches waiting runs until the signal aborts: one pass, a log line when it read any and a warning for each run it could not judge whose failure is new or changed since the last pass, then a pause.
 * @param name What it watches, such as pull or deploy, for its log lines.
 * @param tick One watch pass.
 * @param signal Stops the loop.
 * @param logger Where passes and failures are logged.
 * @param every How long to pause between passes, in milliseconds.
 * @returns Once the signal aborted.
 */
export async function watchLoop<
  Tally extends { readonly checked: number; readonly failures?: readonly WatchFailure[] },
>(
  name: string,
  tick: () => Promise<Result<Tally, DatabaseFailure>>,
  signal: AbortSignal,
  logger: Logger,
  every: number = watchMilliseconds,
): Promise<void> {
  let warned: ReadonlyMap<string, string> = new Map();
  while (!signal.aborted) {
    const watched = await tick();
    if (!watched.ok) logger.log('warn', `${name} watch failed`, { code: watched.error.code });
    if (watched.ok) {
      const { failures = [], ...counts } = watched.value;
      if (counts.checked > 0) logger.log('info', `${name}s watched`, counts);
      warned = warnChanged(name, failures, warned, logger);
    }
    await fromPromise(
      () => sleep(every, undefined, { signal }),
      () => undefined,
    );
  }
}
