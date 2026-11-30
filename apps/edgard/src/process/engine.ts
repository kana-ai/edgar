import { triageCap, windowInvestigate } from '@edgar/extension-workflows';
import {
  loadConfiguration,
  loadWorkspace,
  routesOf,
  type AccessSection,
  type MountRouting,
  type Workspace,
} from '@edgar/configuration';
import {
  err,
  ok,
  Secret,
  type Environment,
  type ExtensionMount,
  type CallFailure,
  type MountContext,
  type Feeder,
  type HealthState,
  type Notifier,
  type Problem,
  type Problems,
  type Result,
  type RunId,
  type Tracker,
} from '@edgar/core';
import {
  createDatabase,
  defaultSessionLimits,
  migrateToLatest,
  openMigrationDatabase,
  provisionApplicationLogin,
  transaction,
  type Database,
  type DatabaseURL,
} from '@edgar/database';
import { databaseURLs, workerPoolSize, type Check } from '@edgar/doctor';
import {
  checkTriggers,
  builtInDelivery,
  builtInWorkflows,
  deliverNotice,
  deliverSilence,
  enqueueHealth,
  extraNotifierSubscriber,
  keepDecision,
  failureLog,
  mountState,
  notifierSubscriber,
  pollFeed,
  serveCards,
  silenceSubscriber,
  watchDeploys,
  watchPulls,
  spendCapsOf,
  startEngine,
  type AgentPort,
  type Engine,
  type EngineOptions,
  type OutboxMessage,
  type OutboxSent,
  type PollOptions,
  type RetentionDays,
  type SpendCaps,
  type StageCap,
  type WatchOptions,
  type Workflow,
} from '@edgar/engine';
import { resolveHostModule } from '@edgar/extensions';
import { gitPort, slots } from '@edgar/runtime';
import { releaseBefore, runEnvironments, type RunEnvironments } from '../cards/environments';
import { cardWorkflows, secretsOf } from '../cards/ports';
import { runPage, type SessionSettings } from '../configuration';
import { hostEffects, releaseSlot } from '../sessions/host';
import { hostRoom, noStacks, stackEnvironments, type Stacks } from '../stacks/provider';
import { syncAgents } from './agents';
import {
  ownFailures,
  pollBounds,
  pollLoop,
  sourcesOf,
  syncProjectFeeds,
  unservedFeeders,
  unservedWindows,
  watchLoop,
  type Sources,
} from './feeds';
import { spendMilliseconds, watchSpend } from './spend';
import { workerFloor, type DiskFloor } from './disk';
import { warningsOf, type Logger } from './logger';
import { askSubscriber, deliverAsk, type AskDelivery } from './asks';
import { openSocket, repliesWarning, startReplies, type ReplyState } from './replies';
import { gitOptions, startSessions, type RunningSessions } from './sessions';
import { sweepBounds, sweepLoop, sweepSlots } from './sweep';
import { reportRestart } from './watchdog';
import { filingTrackers, unfiledWindows, windowLoop, windowPorts } from './windows';

/** The engine as the daemon sees it: a health check and a stop. */
export interface DaemonEngine {
  readonly check: () => Check;
  readonly stop: () => Promise<void>;
}

/** Loads the mounted extensions of a workspace; replaced in tests. */
type LoadMounts = (
  root: string,
  environment: Environment,
) => Promise<Result<readonly ExtensionMount[], Problems>>;

/** Where the engine logs, where a bug in a timer goes, the systemd watchdog each healthy heartbeat pings and the worker it last killed, how mounts load (tests replace it), where agent sessions live, when this worker runs them, how many worker processes the deployment runs, the web console's address, the address pull requests link kept images under, and the clock (tests replace it). */
export interface EngineContext {
  readonly logger: Logger;
  readonly fatal: (thrown: unknown) => void;
  readonly processes?: number;
  readonly load?: LoadMounts;
  readonly sessions?: SessionSettings | undefined;
  readonly web?: string | undefined;
  readonly publicAddress?: string | undefined;
  readonly now?: () => Date;
  readonly watchdog?: (() => Promise<void>) | undefined;
  readonly watchdogKilled?: string | undefined;
}

/** How long the started and stopped notices of one deploy share a key: every worker of a rolling deploy starts inside it, and a later restart of the same release gets a pair of its own. */
const healthWindowMilliseconds = 15 * 60_000;

/** How often a worker logs its heartbeat and, while every pass is healthy, stamps its row in `workers`. */
const heartbeatMilliseconds = 30_000;

/**
 * Builds the pull watch's options: the forges, the release, the stop signal, the pass size, and the comment intake that reads the comments on the pull requests it watches as the feeds' poll reads them.
 * @param sources The forges and the extension each comes from.
 * @param comments The poll's options, which the comment intake shares.
 * @param release The release that sends.
 * @param signal The stop signal.
 * @returns The watch options.
 */
function watchOf(
  sources: Sources,
  comments: PollOptions,
  release: string,
  signal: AbortSignal,
): WatchOptions {
  const intake = { comments, kinds: sources.forgeKinds };
  return { forges: sources.forges, release, signal, limit: 50, intake };
}

/**
 * Loads the mounted extensions of a workspace's `edgar.config.ts`.
 * @param root The workspace root.
 * @param environment The workspace's variables.
 * @returns The mounts, or the configuration's problems.
 */
async function loadMounts(
  root: string,
  environment: Environment,
): Promise<Result<readonly ExtensionMount[], Problems>> {
  const loaded = await loadConfiguration(root, environment, resolveHostModule);
  return loaded.ok ? ok(loaded.value.mounts) : loaded;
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
async function slotDaysOf(root: string): Promise<Result<number, Problems>> {
  const loaded = await loadWorkspace(root);
  return loaded.ok ? ok(loaded.value.file.retention.slot_days) : loaded;
}

/**
 * Sweeps the slots of finished runs when this worker runs agent sessions; a worker without them makes no slots, so it has none to sweep. A run's slot environment, then its stack, are released before its slot is removed; the stack is found by its stored lease, so a run whose worker restarted still gives its stack back.
 * @param root The workspace root, for slot_days.
 * @param database The worker's database.
 * @param context The logger and the session settings.
 * @param released The runs' slot environments and stacks.
 * @param signal Stops the sweep.
 * @returns Once the signal aborted.
 */
async function sweepOf(
  root: string,
  database: Database,
  context: EngineContext,
  released: { readonly environments: RunEnvironments; readonly stacks: Stacks },
  signal: AbortSignal,
): Promise<void> {
  const settings = context.sessions;
  if (settings === undefined) return;
  const service = slots(
    { slots: settings.slotsRoot, mirrors: settings.mirrorsRoot },
    gitPort,
    releaseBefore(released.environments, releaseBefore(released.stacks, releaseSlot)),
  );
  const options = {
    folder: settings.slotsRoot,
    slots: service,
    slotDays: () => slotDaysOf(root),
    limits: sweepBounds,
  };
  await sweepLoop(async () => sweepSlots(database, options), signal, context.logger);
}

/**
 * An engine that never started, because the workspace or its database URL is missing; the database check says why.
 * @param detail Why it did not start.
 * @returns The engine whose check fails.
 */
function notStarted(detail: string): DaemonEngine {
  return {
    check: () => ({ name: 'engine', status: 'fail', detail }),
    stop: () => Promise.resolve(),
  };
}

/**
 * Migrates the database to the latest schema as its owner, then gives edgar_application its login from the application URL; racing workers wait on the migrator's advisory lock.
 * @param urls The owner's and the application's database URLs.
 * @param logger Where the migration is logged.
 * @returns Nothing, or the migration or login failure.
 */
async function migrate(
  urls: { readonly owner: DatabaseURL; readonly application: DatabaseURL },
  logger: Logger,
): Promise<Result<void, Problem>> {
  const migration = openMigrationDatabase(urls.owner);
  const migrated = await migrateToLatest(migration);
  const login = migrated.ok
    ? await provisionApplicationLogin(migration, new Secret(urls.application))
    : ok(undefined);
  await migration.destroy();
  if (!migrated.ok) return err(migrated.error);
  if (!login.ok) return login;
  logger.log('info', 'migrated', { applied: migrated.value });
  return ok(undefined);
}

/**
 * Logs one heartbeat, and stamps the worker's row while every pass is healthy, so `workers.heartbeat_at` shows which workers are alive and well.
 * @param database The worker's database.
 * @param engine The running engine.
 * @param logger Where the heartbeat is logged.
 * @returns Whether the row was stamped.
 */
export async function beat(
  database: Database,
  engine: Pick<Engine, 'workerId' | 'lagging'>,
  logger: Logger,
): Promise<boolean> {
  const lagging = engine.lagging();
  logger.log('info', 'heartbeat', { worker: engine.workerId, lagging });
  if (lagging.length > 0) return false;
  const stamped = await transaction(database, async (open) =>
    ok(
      await open
        .updateTable('workers')
        .set({ heartbeat_at: new Date() })
        .where('id', '=', engine.workerId)
        .execute(),
    ),
  );
  if (!stamped.ok)
    logger.log('warn', 'heartbeat not stamped', {
      worker: engine.workerId,
      code: stamped.error.code,
    });
  return stamped.ok;
}

/**
 * Beats every heartbeat interval until cleared, and pings the watchdog after each stamped beat, so systemd restarts a worker that is stuck or cannot reach its database; a bug in a beat goes to fatal.
 * @param database The worker's database.
 * @param engine The running engine.
 * @param context The logger, the watchdog, and where a bug goes.
 * @returns The interval, which the stop clears.
 */
function startHeartbeat(
  database: Database,
  engine: Pick<Engine, 'workerId' | 'lagging'>,
  context: Pick<EngineContext, 'logger' | 'fatal' | 'watchdog'>,
): ReturnType<typeof setInterval> {
  return setInterval(() => {
    beat(database, engine, context.logger)
      .then(async (stamped) => (stamped ? context.watchdog?.() : undefined))
      .then(undefined, context.fatal);
  }, heartbeatMilliseconds);
}

/**
 * Queues one notice about a worker of this release starting or stopping; the release and the time window in its dedupe key keep it once however many workers of one deploy do the same, while a later restart of the same release tells people again, and a failure is only logged, since the worker goes on either way. shortcut: a deploy that crosses a window's edge sends its notice twice; key it on a deploy id when deploys carry one.
 * @param database The worker's database.
 * @param health The state, the release and the plain sentences people read.
 * @param context Where a failure is logged, and the clock.
 * @returns Once queued or logged.
 */
async function announce(
  database: Database,
  health: {
    readonly state: HealthState;
    readonly release: string;
    readonly summary: string;
  },
  context: Pick<EngineContext, 'logger' | 'now'>,
): Promise<void> {
  const { state, release, summary } = health;
  const time = (context.now?.() ?? new Date()).getTime();
  const window = Math.floor(time / healthWindowMilliseconds) * healthWindowMilliseconds;
  const dedupeKey = `health:${state}:${release}:${new Date(window).toISOString().slice(0, 16)}`;
  const queued = await transaction(database, async (open) =>
    ok(await enqueueHealth(open, { runId: null, dedupeKey, state, summary })),
  );
  if (!queued.ok)
    context.logger.log('warn', 'health notice not queued', { state, code: queued.error.code });
}

/**
 * Says that a worker is stopping on purpose.
 * @param release The release.
 * @returns The sentence of the stopped notice.
 */
function stopText(release: string): string {
  return `A worker of EDGAR ${release} is stopping, as it does for a deploy or a restart.`;
}

/**
 * Says how many worker processes a release runs on.
 * @param release The release.
 * @param processes The worker processes of the deployment.
 * @returns The sentences of the started notice.
 */
function startedText(release: string, processes: number): string {
  const counted = processes === 1 ? '1 worker process' : `${processes} worker processes`;
  return `EDGAR ${release} started. This deployment runs ${counted}.`;
}

/** What a worker builds from its mounts before the engine starts: the feed sources, the mounts, its runs' slot environments, and the stacks among them. */
interface Prepared {
  readonly sources: Sources;
  readonly mounts: readonly ExtensionMount[];
  readonly environments: RunEnvironments;
  readonly stacks: Stacks;
}

/**
 * Builds the stacks of the projects with `[stack]` on a worker that runs agent sessions, whose checks are the only units that use them; a worker without sessions runs none.
 * @param workspace The loaded workspace.
 * @param database The worker's database, where the leases live.
 * @param context The logger and the session settings.
 * @returns The stacks, or the projects whose slots would share a port.
 */
function stacksOf(
  workspace: Workspace,
  database: Database,
  context: { readonly logger: Logger; readonly sessions?: SessionSettings | undefined },
): Result<Stacks, Problems> {
  if (context.sessions === undefined) return ok(noStacks);
  return stackEnvironments(workspace.projects, {
    database,
    effects: hostEffects,
    room: hostRoom,
    pauseMilliseconds: 5000,
    callMilliseconds: 10 * 60_000,
    logger: context.logger,
  });
}

/**
 * Builds what the worker hands every mount: the workspace's variables, the network, its own state on the database, the worker's log, and Edgar's own failures for an edgar-self mount.
 * @param environment The workspace's variables.
 * @param database The worker's database.
 * @param mounts The mounted extensions.
 * @param logger The worker's log.
 * @returns The host context, the same object for every capability.
 */
export function mountHost(
  environment: Environment,
  database: Database,
  mounts: readonly ExtensionMount[],
  logger: Logger,
): MountContext {
  return {
    environment,
    fetch: (target: string, init: RequestInit) => fetch(target, init),
    socket: openSocket,
    state: (mountId) => mountState(database, mountId),
    log: {
      info: (message, fields) => logger.log('info', message, fields),
      warn: (message, fields) => logger.log('warn', message, fields),
      error: (message, fields) => logger.log('error', message, fields),
    },
    failures: ownFailures(mounts, (mountId) => failureLog(database, mountId)),
  };
}

/**
 * Builds the feed sources from the mounts and syncs the permanent agents and the feeds before the engine claims anything.
 * @param workspace The loaded workspace.
 * @param environment The workspace's variables.
 * @param database The worker's database.
 * @param context The logger, the mount loader and the session settings.
 * @returns The sources, or the first failure.
 */
async function prepare(
  workspace: Workspace,
  environment: Environment,
  database: Database,
  context: {
    readonly logger: Logger;
    readonly load: LoadMounts;
    readonly sessions?: SessionSettings | undefined;
  },
): Promise<Result<Prepared, Problems>> {
  const mounts = await context.load(workspace.root, environment);
  if (!mounts.ok) return mounts;
  const host = mountHost(environment, database, mounts.value, context.logger);
  const sources = sourcesOf(mounts.value, host, workspace.projects);
  if (!sources.ok) return sources;
  if (sources.value.refused.length > 0)
    context.logger.log('warn', 'team trackers take comments only', {
      mounts: sources.value.refused,
    });
  const agents = await syncAgents(workspace, database, context.logger);
  if (!agents.ok) return err([agents.error]);
  const feeds = await syncProjectFeeds(database, workspace.projects, context.logger);
  if (!feeds.ok) return err([feeds.error]);
  const stacks = stacksOf(workspace, database, context);
  if (!stacks.ok) return stacks;
  const providers = new Map([...sources.value.environments, ...stacks.value.providers]);
  const environments = runEnvironments(providers, context.logger);
  return ok({ sources: sources.value, mounts: mounts.value, environments, stacks: stacks.value });
}

/** The start of the subscriber of every notifier mount after the first. */
const extraNotifiers = extraNotifierSubscriber('');

/**
 * Routes a claimed outbox message: a notice to the first notifier mount, which copies it to the other notifier mounts, and a copy to its own mount's notifier, either skipped when its mount is gone or none is mounted; a finding to close to the feeder of its mount, whose decision is then kept; the answer of an ask heard on the channel to that channel; and every other message to the built-in delivery.
 * @param database The worker's database, where a notice's thread is kept.
 * @param notifiers The mounted notifiers by mount id, in mount order.
 * @param web The web console's address, which a notice links its run's page under, when it is set.
 * @param silencing The feeders that can close findings in their scanner, by mount id.
 * @param asks The channel asks are heard on and the filing an ask for work goes to.
 * @returns The engine's delivery.
 */
export function deliveryOf(
  database: Database,
  notifiers: ReadonlyMap<string, Notifier>,
  web: string | undefined,
  silencing: ReadonlyMap<string, Feeder> = new Map(),
  asks: Omit<AskDelivery, 'web'> = { channel: undefined, file: undefined },
): (message: OutboxMessage, signal: AbortSignal) => Promise<Result<OutboxSent, CallFailure>> {
  const [first, ...others] = [...notifiers];
  const extras = new Map(
    others.map(([mountId, notifier]) => [extraNotifierSubscriber(mountId), notifier]),
  );
  const copies = others.map(([mountId]) => mountId);
  return (message, signal) => {
    const page = (run: RunId) => runPage(web, run);
    if (message.subscriber === silenceSubscriber)
      return closeAndKeep(database, silencing, message, signal);
    if (message.subscriber === askSubscriber) return deliverAsk({ ...asks, web }, message, signal);
    if (message.subscriber === notifierSubscriber)
      return deliverNotice(database, first?.[1], message, signal, page, copies);
    if (message.subscriber.startsWith(extraNotifiers))
      return deliverNotice(database, extras.get(message.subscriber), message, signal, page);
    return builtInDelivery(message);
  };
}

/**
 * Closes an owed finding in its scanner, then keeps the person's decision for newer records of it; a decision that cannot be kept is tried again with the close, which then changes nothing in the scanner.
 * @param database The worker's database.
 * @param silencing The feeders that can close findings, by mount id.
 * @param message The claimed outbox message.
 * @param signal Cancels the call.
 * @returns Nothing once closed and kept, or the failure.
 */
async function closeAndKeep(
  database: Database,
  silencing: ReadonlyMap<string, Feeder>,
  message: OutboxMessage,
  signal: AbortSignal,
): Promise<Result<OutboxSent, CallFailure>> {
  const closed = await deliverSilence(silencing, message, signal);
  return closed.ok ? keepDecision(database, message) : closed;
}

/**
 * Picks the feeders of a worker that can close findings in their scanner: those of mounts that set upstream = true.
 * @param sources The worker's sources.
 * @returns Those feeders by mount id.
 */
function silencingOf(sources: Sources): ReadonlyMap<string, Feeder> {
  return new Map(
    [...sources.feeders]
      .filter(([, mounted]) => mounted.feeder.silence !== undefined)
      .map(([mount, mounted]) => [mount, mounted.feeder]),
  );
}

/**
 * Reports the engine's health from the passes that have not succeeded lately, and warns, never fails, while the worker is low on disk or its Slack listener is stopped, so neither fails a deploy's health check.
 * @param engine The running engine.
 * @param replies The Slack listener's state.
 * @param disk The worker's disk floor.
 * @returns The engine check.
 */
function engineCheck(engine: Pick<Engine, 'lagging'>, replies: ReplyState, disk: DiskFloor): Check {
  const lagging = engine.lagging();
  if (lagging.length > 0)
    return { name: 'engine', status: 'fail', detail: `lagging: ${lagging.join(', ')}` };
  const warning = disk.warning() ?? repliesWarning(replies);
  return warning === undefined
    ? { name: 'engine', status: 'pass', detail: 'every pass succeeded lately' }
    : { name: 'engine', status: 'warn', detail: warning };
}

/** What the engine of a worker runs on: its database, URL, release, slots, sources, `[access]`, agent port, workflows, triage cap, money caps, the routing of each shared feeder mount and the projects whose windows it starts. */
interface RunOptions {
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
  readonly stacks: Stacks;
  readonly secrets: readonly string[];
}

/** How long the loop that serves card requests sleeps between passes, so an Admin's ask is read within seconds. */
const cardMilliseconds = 2_000;

/**
 * Starts the feed poll loop and the loop that serves the cards an Admin asked runs for, on the same options.
 * @param database The worker's database.
 * @param polled The poll's options, whose signal stops both loops.
 * @param logger Where both loops log.
 * @returns The two loops, settled once the signal aborted.
 */
function feedLoops(
  database: Database,
  polled: PollOptions,
  logger: Logger,
): readonly [Promise<void>, Promise<void>] {
  const { signal } = polled;
  return [
    pollLoop(() => pollFeed(database, polled), signal, logger),
    watchLoop('card', () => serveCards(database, polled), signal, logger, cardMilliseconds),
  ];
}

/**
 * Watches the workspace's money caps once a minute, when it sets any, so a reached cap is told once per window.
 * @param database The worker's database.
 * @param caps The workspace's money caps.
 * @param signal Stops the watch.
 * @param logger Where a failed look is logged.
 * @returns The watch, done once stopped.
 */
function spendLoop(
  database: Database,
  caps: SpendCaps,
  signal: AbortSignal,
  logger: Logger,
): Promise<void> {
  if (caps.daily === undefined && caps.monthly === undefined) return Promise.resolve();
  return watchLoop('spend', () => watchSpend(database, caps), signal, logger, spendMilliseconds);
}

/**
 * Builds what the engine of a worker runs on: its database, workflows, slots, delivery, retention, triage cap, disk floor and money caps.
 * @param options The worker's run options.
 * @param context Where the engine logs, and the web console's address.
 * @param signal Stops the engine.
 * @returns The engine options.
 */
function engineOptionsOf(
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
    owed: sources.owed,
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

/**
 * Starts the engine, the feed poll loop, the pull watch and the hearing of replies on a prepared database, with a heartbeat.
 * @param options The engine's database, URL, release, slots, sources, `[access]`, triage cap, money caps, and the runs' slot environments and stacks.
 * @param context Where the engine logs, and where a bug goes.
 * @returns The engine, or the database failure that kept it from starting.
 */
async function run(
  options: RunOptions,
  context: EngineContext,
): Promise<Result<DaemonEngine, Problems>> {
  const { database, root, release, slots, sources, access, workflows, routes } = options;
  const { logger } = context;
  const controller = new AbortController();
  const signal = controller.signal;
  const engine = await startEngine(engineOptionsOf(options, context, signal));
  if (!engine.ok) return err([engine.error]);
  logger.log('info', 'engine started', { worker: engine.value.workerId, release, slots });
  const summary = startedText(release, context.processes ?? 1);
  await announce(database, { state: 'started', release, summary }, context);
  const feeds = { ...pollBounds, feeders: sources.feeders, workflows, release, signal };
  const held = new Map<string, boolean>();
  const fixes = { releases: sources.releases, forges: sources.forges, held };
  const polled = {
    ...feeds,
    access: { grants: access.grants, bots: [] },
    routes,
    fixes,
  };
  const feeding = feedLoops(database, polled, logger);
  const watch = {
    ...watchOf(sources, polled, release, signal),
    streaks: new Map<string, number>(),
  };
  const watching = watchLoop('pull', () => watchPulls(database, watch), signal, logger);
  const now = () => new Date();
  const deploys = { ...watch, releases: sources.releases, now, held, streaks: new Map() };
  const deploying = watchLoop('deploy', () => watchDeploys(database, deploys), signal, logger);
  const slack = startReplies(sources, { ...options, logger }, signal);
  const sweeping = sweepOf(root, database, context, options, signal);
  const windowing = windowLoop(database, options.projects, { ...feeds, ...sources }, logger);
  const capping = spendLoop(database, options.spend, signal, logger);
  const heartbeat = startHeartbeat(database, engine.value, { ...context, logger });
  return ok({
    check: () => engineCheck(engine.value, slack.state, options.disk),
    stop: async () => {
      clearInterval(heartbeat);
      await announce(database, { state: 'stopped', release, summary: stopText(release) }, context);
      controller.abort();
      const loops = [...feeding, watching, deploying, slack.heard, sweeping, windowing, capping];
      await Promise.all([engine.value.stopped, ...loops]);
    },
  });
}

/** What a worker's engine starts from once its database is migrated. */
interface Launch {
  readonly workspace: Workspace;
  readonly environment: Environment;
  readonly database: Database;
  readonly url: DatabaseURL;
  readonly release: string;
}

/**
 * Starts this worker's agent sessions when it has session settings; without them the engine runs every step but agent steps.
 * @param input The workspace, its variables and the database.
 * @param prepared The mounted extensions, which provide the runtimes, and the runs' slot environments.
 * @param context The logger and the session settings.
 * @returns The sessions, undefined when this worker runs none, or why they cannot start.
 */
async function sessionsOf(
  input: Launch,
  prepared: Prepared,
  context: EngineContext,
): Promise<Result<RunningSessions | undefined, Problems>> {
  if (context.sessions === undefined) {
    context.logger.log('info', 'sessions off', {});
    return ok(undefined);
  }
  const { workspace, environment, database } = input;
  const logger = context.logger;
  const { mounts, environments } = prepared;
  const logs = prepared.sources.logs;
  const sessions = { workspace, environment, database, mounts, logger, environments, logs };
  return startSessions(context.sessions, sessions);
}

/**
 * Lists the workflows this worker runs: the built-in ones, and card.to-pr, card.revise, card.answer, pr.review and window.investigate when it runs agent sessions, since their agent steps need them.
 * @param input The workspace, its variables and the database.
 * @param prepared The forges the card workflow pushes through, the runs' slot environments its checks get, and the log sources the windows read.
 * @param sessions The running sessions, whose registry tunnel the card's checks use.
 * @param context The logger and the session settings.
 * @returns The workflows, or why a card workflow cannot be built.
 */
function workflowsOf(
  input: Launch,
  prepared: Prepared,
  sessions: RunningSessions | undefined,
  context: EngineContext,
): Result<readonly Workflow[], Problem> {
  const { workspace, environment, database } = input;
  const builtIn = builtInWorkflows(database);
  if (context.sessions === undefined || sessions === undefined) return ok(builtIn);
  const { sources } = prepared;
  const cards = cardWorkflows({
    database,
    workspace,
    environment,
    settings: context.sessions,
    forges: sources.forges,
    evidence: new Map([...sources.evidence, ...prepared.stacks.evidence]),
    silences: new Set(silencingOf(sources).keys()),
    git: {
      ...gitOptions(environment, (target: string, init: RequestInit) => fetch(target, init)),
      warn: warningsOf(context.logger),
    },
    logger: context.logger,
    registryProxyUrl: sessions.registryProxyUrl,
    environments: prepared.environments,
    publicAddress: context.publicAddress,
  });
  if (!cards.ok) return cards;
  const windows = windowInvestigate(
    windowPorts(database, sources.logs, sources.trackers, workspace.projects),
  );
  if (!windows.ok) return windows;
  const workflows = [...builtIn, ...cards.value, windows.value];
  const triggers = checkTriggers(workflows);
  return triggers.ok ? ok(workflows) : triggers;
}

/**
 * Warns once at start about the feeders this worker leaves unpolled and the `[[investigate]]` entries it leaves unrun, as a worker without agent sessions does, since their items and windows would otherwise wait for a worker that never comes, with no word; and on a worker that runs them, about the entries whose tracker cannot file findings, whose windows never start a run.
 * @param projects The workspace's projects.
 * @param workflows The workflows this worker runs.
 * @param logger The logger.
 * @param trackers Every tracker built, by mount id.
 */
function warnUnserved(
  projects: Workspace['projects'],
  workflows: readonly Workflow[],
  logger: Logger,
  trackers: ReadonlyMap<string, Tracker>,
): void {
  const unserved = unservedFeeders(
    projects,
    workflows.map((workflow) => workflow.name),
  );
  if (unserved.length > 0)
    logger.log('warn', 'feeders not polled', {
      feeders: unserved,
      fix: 'Give this worker the session variables, so it runs the card workflows, or start a worker that has them.',
    });
  const unrun = unservedWindows(
    projects,
    workflows.map((workflow) => workflow.name),
  );
  if (unrun.length > 0)
    logger.log('warn', 'investigate entries not run', {
      entries: unrun,
      fix: 'Give this worker the session variables, so it runs window.investigate, or start a worker that has them.',
    });
  const unfiled = unrun.length > 0 ? [] : unfiledWindows(projects, filingTrackers(trackers));
  if (unfiled.length > 0)
    logger.log('warn', 'investigate entries not filed', {
      entries: unfiled,
      fix: 'Point each entry at a tracker that files and lists cards, such as a linear mount; until then its windows start no run.',
    });
}

/**
 * Joins the engine and its sessions, so one stop ends both, the engine first.
 * @param engine The running engine.
 * @param sessions The agent sessions, when this worker runs them.
 * @returns The engine whose stop also stops the sessions.
 */
function stoppingBoth(
  engine: DaemonEngine,
  sessions: { readonly stop: () => Promise<void> } | undefined,
): DaemonEngine {
  return {
    check: engine.check,
    stop: async () => {
      await engine.stop();
      await sessions?.stop();
    },
  };
}

/**
 * Prepares the feeds and agents, starts the sessions and runs the engine; a failure stops what already started.
 * @param input The workspace, its variables, the database, its URL and the release.
 * @param context Where the engine logs, where a bug goes, the mount loader and the session settings.
 * @returns The engine, or the failures the supervisor restarts on.
 */
async function launch(
  input: Launch,
  context: EngineContext,
): Promise<Result<DaemonEngine, Problems>> {
  const { workspace, environment, database } = input;
  const prepared = await prepare(workspace, environment, database, {
    logger: context.logger,
    load: context.load ?? loadMounts,
    sessions: context.sessions,
  });
  if (!prepared.ok) return prepared;
  const sessions = await sessionsOf(input, prepared.value, context);
  if (!sessions.ok) return sessions;
  const workflows = workflowsOf(input, prepared.value, sessions.value, context);
  if (!workflows.ok) {
    await sessions.value?.stop();
    return err([workflows.error]);
  }
  const { trackers } = prepared.value.sources;
  warnUnserved(workspace.projects, workflows.value, context.logger, trackers);
  const started = await run(
    {
      database,
      url: input.url,
      root: workspace.root,
      release: input.release,
      slots: workspace.file.workers.slots,
      sources: prepared.value.sources,
      access: workspace.file.access,
      agents: sessions.value?.agents,
      workflows: workflows.value,
      cap: triageCap(workspace.file.limits.triage_concurrency),
      routes: routesOf(workspace.file, workspace.projects),
      chatAnswerUsd: workspace.file.limits.chat_answer_usd,
      environments: prepared.value.environments,
      stacks: prepared.value.stacks,
      projects: workspace.projects,
      disk: workerFloor(input, context),
      spend: spendCapsOf(workspace.file.limits),
      secrets: secretsOf(environment),
    },
    context,
  );
  if (!started.ok) {
    await sessions.value?.stop();
    return started;
  }
  if (context.watchdogKilled !== undefined)
    await reportRestart(database, input.release, context.watchdogKilled, context.logger);
  return ok(stoppingBoth(started.value, sessions.value));
}

/**
 * Migrates the workspace's database, syncs its agents and feeds, registers this process as a worker and starts the engine and the feed poll loop.
 * @param workspace The loaded workspace, or undefined when it did not load.
 * @param environment The workspace's variables.
 * @param release The release this process runs.
 * @param context Where the engine logs, where a bug goes, and the mount loader.
 * @returns The engine, or the failures the supervisor restarts on.
 */
export async function startDaemonEngine(
  workspace: Workspace | undefined,
  environment: Environment,
  release: string,
  context: EngineContext,
): Promise<Result<DaemonEngine, Problems>> {
  if (workspace === undefined) return ok(notStarted('the workspace did not load'));
  const urls = databaseURLs(workspace, environment);
  if (!urls.ok) return ok(notStarted(urls.error.map((found) => found.code).join(', ')));
  const migrated = await migrate(urls.value, context.logger);
  if (!migrated.ok) return err([migrated.error]);
  const poolSize = workerPoolSize(workspace.file.workers.slots);
  const url = urls.value.application;
  const database = createDatabase({ ...defaultSessionLimits, url, poolSize });
  const started = await launch({ workspace, environment, database, url, release }, context);
  if (!started.ok) {
    await database.destroy();
    return started;
  }
  return ok({
    check: started.value.check,
    stop: async () => {
      await started.value.stop();
      await database.destroy();
    },
  });
}
