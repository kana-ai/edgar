import { cardWorkflow, triageCap, windowFile, windowInvestigate } from '@edgar/extension-workflows';
import { routesOf, type MountRouting, type Workspace } from '@edgar/configuration';
import {
  err,
  ok,
  type Environment,
  type Problem,
  type Problems,
  type Result,
  type Forge,
  type Tracker,
} from '@edgar/core';
import type { Database, DatabaseURL } from '@edgar/database';
import {
  checkTriggers,
  builtInWorkflows,
  commitGaps,
  runBudgetOf,
  spendCapsOf,
  unknownWorkflowRuns,
  type Workflow,
} from '@edgar/engine';
import { cardWorkflows, secretsOf } from '../cards/ports';
import { deskSecrets } from '../sessions/desk';
import { unservedFeeders, unservedWindows } from './feeds';
import { workerFloor } from './disk';
import { warningsOf, type Logger } from './logger';
import { gitOptions, startSessions, type RunningSessions } from './sessions';
import { reminderPlanOf } from './reminders';
import { reportRestart } from './watchdog';
import { filingTrackers, unfiledWindows, windowPorts } from './windows';
import type { DaemonEngine, EngineContext } from './context';
import { provenReasonsOf, silencingOf } from './delivery';
import { run } from './loops';
import type { RunOptions } from './options';
import { loadMounts, prepare, type Prepared } from './mounts';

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
  const { logs, forges, tools } = prepared.sources;
  return startSessions(context.sessions, {
    workspace,
    environment,
    database,
    mounts,
    forges,
    logger,
    environments,
    logs,
    tools,
    secrets: deskSecrets(secretsOf(environment), mounts, environment),
  });
}

/**
 * Lists the workflows this worker runs: the built-in ones, and card.to-pr, card.revise, card.answer, pr.review, window.investigate and window.file when it runs agent sessions, since their agent steps need them.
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
    provenReasons: provenReasonsOf(sources),
    git: {
      ...gitOptions(sources.forges),
      warn: warningsOf(context.logger),
    },
    logger: context.logger,
    registryProxyUrl: sessions.registryProxyUrl,
    environments: prepared.environments,
    publicAddress: context.publicAddress,
  });
  if (!cards.ok) return cards;
  const ports = windowPorts(database, sources.logs, sources.trackers, workspace.projects);
  const investigate = windowInvestigate(ports);
  if (!investigate.ok) return investigate;
  const file = windowFile(ports);
  if (!file.ok) return file;
  const workflows = [...builtIn, ...cards.value, investigate.value, file.value];
  const triggers = checkTriggers(workflows);
  return triggers.ok ? ok(workflows) : triggers;
}

/**
 * Warns once at start about the unfinished runs whose workflow no worker of this release runs, since nothing claims or adopts them and they would wait with no word; a worker that runs every workflow calls it.
 * @param database The typed database.
 * @param names The names of every workflow this worker runs.
 * @param logger The logger.
 * @returns Nothing; a failed read is logged with its code.
 */
export async function warnStranded(
  database: Database,
  names: readonly string[],
  logger: Logger,
): Promise<void> {
  const stranded = await unknownWorkflowRuns(database, names);
  if (!stranded.ok) {
    logger.log('warn', 'stranded runs not checked', { code: stranded.error.code });
    return;
  }
  if (stranded.value.length === 0) return;
  logger.log('warn', 'runs stranded', {
    workflows: stranded.value,
    fix: 'No worker of this release runs these workflows, so their runs wait forever. Start a worker of a release that runs them, or stop each run with edgar runs stop.',
  });
}

/**
 * Builds the routing of each shared mount, naming each project's repositories with the forge mount they are pushed through.
 * @param workspace The workspace.
 * @param prepared The mounts built.
 * @returns The routing by mount.
 */
function routesFor(workspace: Workspace, prepared: Prepared): ReadonlyMap<string, MountRouting> {
  return routesOf(workspace.file, workspace.projects, [...prepared.sources.forges.keys()]);
}

/**
 * Warns once at start about each shared mount where routing by commit is off because a project's commits cannot be asked about, when another project's could, so the gap is not silent; a mount where no project's can is logged as information.
 * @param routes The routing of each shared mount.
 * @param forges The forges by mount.
 * @param logger The logger.
 */
function warnCommitRouting(
  routes: ReadonlyMap<string, MountRouting>,
  forges: ReadonlyMap<string, Forge>,
  logger: Logger,
): void {
  for (const [mount, routing] of routes) {
    const { gaps, askable } = commitGaps(routing, forges);
    if (gaps.length === 0) continue;
    logger.log(askable ? 'warn' : 'info', 'commit routing off', {
      mount,
      projects: gaps,
      fix: 'Give each project that reads the mount only owner/name repositories pushed through a forge mount that can look up commits, such as github, or route its items by label.',
    });
  }
}

/**
 * Warns once at start about the runs no worker of this release can carry, on a worker that runs the card workflows and so knows them all, and about the feeders this worker leaves unpolled and the `[[investigate]]` entries it leaves unrun, as a worker without agent sessions does, since their items and windows would otherwise wait for a worker that never comes, with no word; and on a worker that runs them, about the entries whose tracker cannot file findings, whose windows never start a run.
 * @param database The typed database.
 * @param projects The workspace's projects.
 * @param workflows The workflows this worker runs.
 * @param logger The logger.
 * @param sources Every tracker and forge built, by mount id, and the routing of each shared mount, whose commit routing is warned about too.
 * @param sources.trackers Every tracker built.
 * @param sources.forges Every forge built.
 * @param sources.routes The routing of each shared mount.
 * @returns Nothing, once every warning is logged.
 */
async function warnUnserved(
  database: Database,
  projects: Workspace['projects'],
  workflows: readonly Workflow[],
  logger: Logger,
  sources: {
    readonly trackers: ReadonlyMap<string, Tracker>;
    readonly forges: ReadonlyMap<string, Forge>;
    readonly routes: ReadonlyMap<string, MountRouting>;
  },
): Promise<void> {
  warnCommitRouting(sources.routes, sources.forges, logger);
  const names = workflows.map((workflow) => workflow.name);
  if (names.includes(cardWorkflow)) await warnStranded(database, names, logger);
  const unserved = unservedFeeders(projects, names);
  if (unserved.length > 0)
    logger.log('warn', 'feeders not polled', {
      feeders: unserved,
      fix: 'Give this worker the session variables, so it runs the card workflows, or start a worker that has them.',
    });
  const unrun = unservedWindows(projects, names);
  if (unrun.length > 0)
    logger.log('warn', 'investigate entries not run', {
      entries: unrun,
      fix: 'Give this worker the session variables, so it runs window.investigate, or start a worker that has them.',
    });
  const unfiled =
    unrun.length > 0 ? [] : unfiledWindows(projects, filingTrackers(sources.trackers));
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
 * Reads what the worker's watches take from edgar.toml: the workspace's money caps, each new run's money cap and the reminder plan.
 * @param file The parsed edgar.toml.
 * @param zone The workspace's time zone, which quiet hours follow.
 * @returns Those settings.
 */
function watchedOf(
  file: Workspace['file'],
  zone: string,
): Pick<RunOptions, 'spend' | 'runBudget' | 'reminders'> {
  return {
    spend: spendCapsOf(file.limits),
    runBudget: runBudgetOf(file.limits),
    reminders: reminderPlanOf(file.reminders, zone),
  };
}

/**
 * Prepares the feeds and agents, starts the sessions and runs the engine; a failure stops what already started.
 * @param input The workspace, its variables, the database, its URL and the release.
 * @param context Where the engine logs, where a bug goes, the mount loader and the session settings.
 * @returns The engine, or the failures the supervisor restarts on.
 */
export async function launch(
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
  const sources = { ...prepared.value.sources, routes: routesFor(workspace, prepared.value) };
  await warnUnserved(database, workspace.projects, workflows.value, context.logger, sources);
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
      routes: sources.routes,
      chatAnswerUsd: workspace.file.limits.chat_answer_usd,
      environments: prepared.value.environments,
      stacks: prepared.value.stacks,
      projects: workspace.projects,
      disk: workerFloor(input, context),
      ...watchedOf(workspace.file, context.timeZone ?? 'UTC'),
      secrets: secretsOf(environment),
    },
    context,
  );
  if (!started.ok) {
    await sessions.value?.stop();
    return started;
  }
  if (context.watchdogKilled !== undefined) reportRestart(context.watchdogKilled, context.logger);
  return ok(stoppingBoth(started.value, sessions.value));
}
