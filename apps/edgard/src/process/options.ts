import { partsNowOf } from '../cards/parts';
import { lateAnnounceOf } from '../cards/records';
import {
  loadWorkspace,
  type AccessSection,
  type MountRouting,
  type Project,
  type Workspace,
} from '@edgar/configuration';
import { ok, type MicroUsd, type Problems, type Result } from '@edgar/core';
import type { Database, DatabaseURL } from '@edgar/database';
import {
  heldCards,
  type AgentPort,
  type EngineOptions,
  type PollOptions,
  type RetentionDays,
  type SpendCaps,
  type StageCap,
  type WatchOptions,
  type Workflow,
} from '@edgar/engine';
import type { RunEnvironments } from '../cards/environments';
import { runPage } from '../configuration';
import type { Stacks } from '../stacks/provider';
import type { Sources } from './feeds';
import type { DiskFloor } from './disk';
import type { EngineContext } from './context';
import { deliveryOf, silencingOf } from './delivery';
import type { ReminderPlan } from './reminders';

/**
 * Builds the pull watch's options: the forges, the release, the stop signal, the pass size, and the comment intake that reads the comments on the pull requests it watches as the feeds' poll reads them.
 * @param sources The forges and the extension each comes from.
 * @param comments The poll's options, which the comment intake shares.
 * @param release The release that sends.
 * @param signal The stop signal.
 * @param projects The workspace's projects, which a late announcement of a change across repositories reads.
 * @returns The watch options.
 */
export function watchOf(
  sources: Sources,
  comments: PollOptions,
  release: string,
  signal: AbortSignal,
  projects: readonly Project[],
): WatchOptions {
  const intake = { comments, kinds: sources.forgeKinds };
  const late = lateAnnounceOf(partsNowOf(projects));
  return { forges: sources.forges, release, signal, limit: 50, intake, late };
}

/**
 * Rereads the workspace's retention setting, so a change to edgar.toml applies on the next retention pass.
 * @param root The workspace root.
 * @returns The retention, or the workspace's problems.
 */
async function retentionOf(root: string): Promise<Result<RetentionDays, Problems>> {
  const loaded = await loadWorkspace(root);
  return loaded.ok ? ok(loaded.value.file.retention.days) : loaded;
}

/**
 * Rereads the workspace's `[retention] slot_days`, so a change to edgar.toml applies on the next sweep.
 * @param root The workspace root.
 * @returns The days a failed run keeps its slot, or the workspace's problems.
 */
export async function slotDaysOf(root: string): Promise<Result<number, Problems>> {
  const loaded = await loadWorkspace(root);
  return loaded.ok ? ok(loaded.value.file.retention.slot_days) : loaded;
}

/** What the engine of a worker runs on: its database, URL, release, slots, sources, `[access]`, agent port, workflows, triage cap, money caps, each new run's money cap, the reminder plan, the routing of each shared feeder mount and the projects whose windows it starts. */
export interface RunOptions {
  readonly database: Database;
  readonly projects: Workspace['projects'];
  readonly url: DatabaseURL;
  readonly root: string;
  readonly release: string;
  readonly slots: number;
  readonly sources: Sources;
  readonly access: AccessSection;
  readonly agents: AgentPort | undefined;
  readonly workflows: readonly Workflow[];
  readonly cap: StageCap;
  readonly routes: ReadonlyMap<string, MountRouting>;
  readonly chatAnswerUsd: number | undefined;
  readonly environments: RunEnvironments;
  readonly disk: DiskFloor;
  readonly spend: SpendCaps;
  readonly runBudget: MicroUsd;
  readonly reminders: ReminderPlan | undefined;
  readonly stacks: Stacks;
  readonly secrets: readonly string[];
}

/**
 * Builds what the engine of a worker runs on: its database, workflows, slots, delivery, the owed-write target, which checks who holds a run's card before writing to it on a mount Edgar feeds from, retention, triage cap, disk floor and money caps.
 * @param options The worker's run options.
 * @param context Where the engine logs, and the web console's address.
 * @param signal Stops the engine.
 * @returns The engine options.
 */
export function engineOptionsOf(
  options: RunOptions,
  context: EngineContext,
  signal: AbortSignal,
): EngineOptions {
  const { database, url, root, release, slots, sources, agents, workflows, cap } = options;
  return {
    database,
    url,
    release,
    workflows,
    slots,
    deliver: deliveryOf(database, sources.notifiers, context.web, silencingOf(sources), sources),
    owed: heldCards(sources.owed, { database, release, feeders: sources.feeders }),
    secrets: options.secrets,
    signal,
    log: context.logger.log,
    retention: () => retentionOf(root),
    cap,
    room: options.disk.room,
    spend: options.spend,
    runPage: (run) => runPage(context.web, run),
    ...(agents === undefined ? {} : { agents }),
  };
}
