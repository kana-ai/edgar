import { err, ok, type Forge, type Problems, type Result, type Schedule } from '@edgar/core';
import { storedAccess } from '@edgar/access';
import type { AccessSection } from '@edgar/configuration';
import { read, type Database, type DatabaseFailure } from '@edgar/database';
import type { Check } from '@edgar/doctor';
import {
  breakOnCrashes,
  commitChecksOf,
  pollFeed,
  runSchedules,
  serveCards,
  watchDeploys,
  watchPulls,
  startEngine,
  type DeployOptions,
  type DeployTarget,
  type Engine,
  type PollOptions,
  type SpendCaps,
} from '@edgar/engine';
import { gitPort, slots } from '@edgar/runtime';
import { releaseBefore, type RunEnvironments } from '../cards/environments';
import { releaseSlot } from '../sessions/host';
import { releaseEnded } from '../stacks/leases';
import type { Stacks } from '../stacks/provider';
import { pollBounds, pollLoop, watchLoop } from './feeds';
import { announceEndedDrafts } from '../cards/ended';
import { notifyOf, oweOf } from '../cards/records';
import { announceEnded } from '@edgar/extension-workflows';
import { spendMilliseconds, watchSpend } from './spend';
import { watchDigests } from './digest';
import type { DiskFloor } from './disk';
import type { Logger } from './logger';
import { repliesWarning, startReplies, type ReplyState } from './replies';
import { sweepBounds, sweepLoop, sweepSlots, type SweepTally } from './sweep';
import { watchReminders, type ReminderPlan } from './reminders';
import { windowLoop } from './windows';
import type { DaemonEngine, EngineContext } from './context';
import { startHeartbeat } from './heartbeat';
import { engineOptionsOf, type RunOptions, slotDaysOf, watchOf } from './options';

/**
 * Sweeps the slots of finished runs when this worker runs agent sessions; a worker without them makes no slots, so it has none to sweep. Each pass first takes down the stack of every run that ended, though its slot folder may stay for a retry, then sweeps; a run's slot environment, then its stack, are released before its slot is removed. A stack is found by its stored lease, so a run whose worker restarted still gives its stack back.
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
  const pass = async (): Promise<Result<SweepTally, Problems>> => {
    const ended = await releaseEnded(database, released.stacks.release);
    if (!ended.ok)
      context.logger.log('warn', 'ended stacks not released', { code: ended.error.code });
    return sweepSlots(database, options);
  };
  await sweepLoop(pass, signal, context.logger);
}

/**
 * Reports the engine's health from the passes that have not succeeded lately, and warns, never fails, while the worker is low on disk or its chat listener is stopped, so neither fails a deploy's health check.
 * @param engine The running engine.
 * @param replies The chat listener's state.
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

/** How long the loop that serves card requests sleeps between passes, so an Admin's ask is read within seconds. */
const cardMilliseconds = 2_000;

/**
 * Runs one pass of intake with the grants as they stand now, so a role an Admin changed applies at the next pass.
 * @param database The worker's database.
 * @param access `[access]`, the seed of roles the database does not hold yet.
 * @param polled The poll's options.
 * @param pass The pass.
 * @returns The pass's tally, or the database failure.
 */
async function withGrantsNow<Tally>(
  database: Database,
  access: AccessSection,
  polled: PollOptions,
  pass: (options: PollOptions) => Promise<Result<Tally, DatabaseFailure>>,
): Promise<Result<Tally, DatabaseFailure>> {
  const now = await read(database, (reader) => storedAccess(reader, access));
  if (!now.ok) return now;
  return pass({ ...polled, access: { ...polled.access, grants: now.value.grants } });
}

/**
 * Starts the feed poll loop and the loop that serves the cards an Admin asked runs for, on the same options and the grants as they stand at each pass.
 * @param database The worker's database.
 * @param polled The poll's options, whose signal stops both loops.
 * @param access `[access]`, the seed of roles the database does not hold yet.
 * @param logger Where both loops log.
 * @returns The two loops, settled once the signal aborted.
 */
function feedLoops(
  database: Database,
  polled: PollOptions,
  access: AccessSection,
  logger: Logger,
): readonly [Promise<void>, Promise<void>] {
  const { signal } = polled;
  const poll = (options: PollOptions) => pollFeed(database, options);
  const serve = (options: PollOptions) => serveCards(database, options);
  return [
    pollLoop(() => withGrantsNow(database, access, polled, poll), signal, logger),
    watchLoop(
      'card',
      () => withGrantsNow(database, access, polled, serve),
      signal,
      logger,
      cardMilliseconds,
    ),
  ];
}

/**
 * Queues each person's daily summary once a minute, in the 09:00 hour of the workspace's zone, for the people who chose it.
 * @param database The worker's database.
 * @param zone The workspace's IANA zone, UTC unless EDGAR_TIME_ZONE sets one.
 * @param signal Stops the watch.
 * @param logger Where the passes are logged.
 * @returns The watch, done once stopped.
 */
function digestLoop(
  database: Database,
  zone: string,
  signal: AbortSignal,
  logger: Logger,
): Promise<void> {
  return watchLoop('digest', () => watchDigests(database, zone, new Date()), signal, logger);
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
 * Reminds the people waiting runs wait on once a minute, when `[reminders]` turns reminders on.
 * @param database The worker's database.
 * @param plan The reminder plan, undefined when reminders are off.
 * @param signal Stops the watch.
 * @param logger Where the passes are logged.
 * @returns The watch, done once stopped.
 */
function reminderLoop(
  database: Database,
  plan: ReminderPlan | undefined,
  signal: AbortSignal,
  logger: Logger,
): Promise<void> {
  if (plan === undefined) return Promise.resolve();
  return watchLoop('reminder', () => watchReminders(database, plan, new Date()), signal, logger);
}

/**
 * Starts the watches that tell people about their own runs: the reminders of runs that wait on them, and their daily summaries.
 * @param database The worker's database.
 * @param plan The reminder plan, undefined when reminders are off.
 * @param context The logger and the workspace's time zone.
 * @param signal Stops both watches.
 * @returns The two watches, done once stopped.
 */
function peopleLoops(
  database: Database,
  plan: ReminderPlan | undefined,
  context: EngineContext,
  signal: AbortSignal,
): readonly [Promise<void>, Promise<void>] {
  return [
    reminderLoop(database, plan, signal, context.logger),
    digestLoop(database, context.timeZone ?? 'UTC', signal, context.logger),
  ];
}

/**
 * Runs the mounts' schedules each minute, when any mount has one; each run is logged by the pass, and the loop logs how many ran and failed.
 * @param database The worker's database.
 * @param schedules The schedules by mount id.
 * @param signal Stops the loop and every run.
 * @param logger Where the runs and passes are logged.
 * @returns The loop, done once stopped.
 */
function scheduleLoop(
  database: Database,
  schedules: ReadonlyMap<string, Schedule>,
  signal: AbortSignal,
  logger: Logger,
): Promise<void> {
  if (schedules.size === 0) return Promise.resolve();
  const options = { schedules, signal, log: logger.log };
  const pass = async () => {
    const ran = await runSchedules(database, options);
    return ran.ok ? ok({ checked: ran.value.ran, failed: ran.value.failed }) : ran;
  };
  return watchLoop('schedule', pass, signal, logger);
}

/**
 * Reads where each project's merged fixes run now, as its configuration names it, by project name.
 * @param projects The workspace's projects.
 * @returns The releases target of each project that names one.
 */
function releaseTargets(projects: RunOptions['projects']): ReadonlyMap<string, DeployTarget> {
  return new Map(
    projects.flatMap(({ file }): [string, DeployTarget][] =>
      file.releases === undefined
        ? []
        : [
            [
              file.project.name,
              {
                releases: file.releases.mount,
                service: file.releases.service,
                environment: file.releases.environment,
              },
            ],
          ],
    ),
  );
}

/**
 * Starts the watch on card runs that ended with a draft nobody was told of, so a person marking it ready on the forge announces it once, as `announceEndedDrafts` says.
 * @param database The worker's database.
 * @param forges The mounted forges.
 * @param signal Stops the loop.
 * @param logger Where a failed pass is logged.
 * @returns The loop, done once its signal stops it.
 */
function endedLoop(
  database: Database,
  forges: ReadonlyMap<string, Forge>,
  signal: AbortSignal,
  logger: Logger,
): Promise<void> {
  const ports = { owe: oweOf(), notify: notifyOf(), now: () => new Date() };
  const announce = { forges, signal, announce: announceEnded.bind(undefined, ports) };
  return watchLoop('ended draft', () => announceEndedDrafts(database, announce), signal, logger);
}

/**
 * Starts the deploy watch, which judges each run waiting for its merged fix against its project's current releases target.
 * @param database The worker's database.
 * @param watch The releases, forges, compare answers, release, stop signal and pass size.
 * @param projects The workspace's projects.
 * @param logger Where a failed pass is logged.
 * @returns The loop, done once its signal stops it.
 */
function deployLoop(
  database: Database,
  watch: Omit<DeployOptions, 'now' | 'targets'>,
  projects: RunOptions['projects'],
  logger: Logger,
): Promise<void> {
  const now = () => new Date();
  const deploys = { ...watch, now, targets: releaseTargets(projects) };
  return watchLoop('deploy', () => watchDeploys(database, deploys), watch.signal, logger);
}

/**
 * Starts the engine, the feed poll loop, the pull watch, the crash breaker and the hearing of replies on a prepared database, with a heartbeat.
 * @param options The engine's database, URL, release, slots, sources, `[access]`, triage cap, money caps, and the runs' slot environments and stacks.
 * @param context Where the engine logs, and where a bug goes.
 * @returns The engine, or the database failure that kept it from starting.
 */
export async function run(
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
  const budget = options.runBudget;
  const { feeders, kinds } = sources;
  const feeds = { ...pollBounds, budget, feeders, kinds, workflows, release, signal };
  const held = new Map<string, boolean>();
  const fixes = { releases: sources.releases, forges: sources.forges, held };
  const commits = commitChecksOf(sources.forges);
  const polled = { ...feeds, access: { grants: access.grants, bots: [] }, routes, fixes, commits };
  const feeding = feedLoops(database, polled, access, logger);
  const watch = watchOf(sources, polled, release, signal);
  const watching = watchLoop('pull', () => watchPulls(database, watch), signal, logger);
  const fixed = { ...watch, releases: sources.releases, held };
  const deploying = deployLoop(database, fixed, options.projects, logger);
  const listening = startReplies(sources, { ...options, logger }, signal);
  const periodic = [
    sweepOf(root, database, context, options, signal),
    windowLoop(database, options.projects, { ...feeds, ...sources }, logger),
    spendLoop(database, options.spend, signal, logger),
    endedLoop(database, sources.forges, signal, logger),
    watchLoop('crash', () => breakOnCrashes(database), signal, logger),
    ...peopleLoops(database, options.reminders, context, signal),
    scheduleLoop(database, sources.schedules, signal, logger),
  ];
  const heartbeat = startHeartbeat(database, engine.value, { ...context, logger });
  return ok({
    check: () => engineCheck(engine.value, listening.state, options.disk),
    stop: async () => {
      clearInterval(heartbeat);
      controller.abort();
      const loops = [...feeding, watching, deploying, listening.heard, ...periodic];
      await Promise.all([engine.value.stopped, ...loops]);
    },
  });
}
