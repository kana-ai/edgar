import { loadConfiguration, type Project, type Workspace } from '@edgar/configuration';
import {
  err,
  ok,
  workspaceSecrets,
  type Environment,
  type ExtensionMount,
  type MountContext,
  type Problems,
  type ProjectRepository,
  type Result,
} from '@edgar/core';
import type { Database } from '@edgar/database';
import { failureLog, journalSkips, mountState } from '@edgar/engine';
import { resolveHostModule } from '@edgar/extensions';
import { runEnvironments, type RunEnvironments } from '../cards/environments';
import type { SessionSettings } from '../configuration';
import { hostEffects } from '../sessions/host';
import { repositoryNameOf } from './sessions';
import { hostRoom, noStacks, stackEnvironments, type Stacks } from '../stacks/provider';
import { syncAgents } from './agents';
import { ownFailures, sourcesOf, syncProjectFeeds, type Sources } from './feeds';
import type { Logger } from './logger';
import { openSocket } from './replies';
import type { LoadMounts } from './context';

/**
 * Loads the mounted extensions of a workspace's `edgar.config.ts`.
 * @param root The workspace root.
 * @param environment The workspace's variables.
 * @returns The mounts, or the configuration's problems.
 */
export async function loadMounts(
  root: string,
  environment: Environment,
): Promise<Result<readonly ExtensionMount[], Problems>> {
  const loaded = await loadConfiguration(root, environment, resolveHostModule);
  return loaded.ok ? ok(loaded.value.mounts) : loaded;
}

/** What a worker builds from its mounts before the engine starts: the feed sources, the mounts, its runs' slot environments, and the stacks among them. */
export interface Prepared {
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
 * Builds what the worker hands every mount: the workspace's variables, the network, its own state on the database, the worker's log, Edgar's own failures for an edgar-self mount, and every repository the workspace's projects work on, which a code search covers even when no feeder lists it.
 * @param environment The workspace's variables.
 * @param database The worker's database.
 * @param mounts The mounted extensions.
 * @param logger The worker's log.
 * @param projects The workspace's projects, required so no host leaves them out by accident.
 * @returns The host context, the same object for every capability.
 */
export function mountHost(
  environment: Environment,
  database: Database,
  mounts: readonly ExtensionMount[],
  logger: Logger,
  projects: readonly Project[],
): MountContext {
  return {
    projects: projectRepositories(projects),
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
 * Lists every repository the workspace's projects work on, with the forge mount each project file names for it.
 * @param projects The workspace's projects.
 * @returns One entry per repository of each project, in the workspace's order.
 */
function projectRepositories(projects: readonly Project[]): readonly ProjectRepository[] {
  return projects.flatMap(({ file }) =>
    file.repositories.map((entry) => ({
      project: file.project.name,
      repository: repositoryNameOf(entry.url),
      forge: entry.forge,
    })),
  );
}

/**
 * Gives the host context the workspace's one secret store, as `workspaceSecrets` picks it.
 * @param mounts The mounted extensions.
 * @param context The host context, without a secret store.
 * @returns The context every mount is built with, or why the workspace cannot have one store.
 */
export function withSecrets(
  mounts: readonly ExtensionMount[],
  context: MountContext,
): Result<MountContext, Problems> {
  const secrets = workspaceSecrets(mounts, context);
  return secrets.ok ? ok({ ...context, secrets: secrets.value.store }) : err([secrets.error]);
}

/**
 * Builds the feed sources from the mounts and syncs the permanent agents and the feeds before the engine claims anything.
 * @param workspace The loaded workspace.
 * @param environment The workspace's variables.
 * @param database The worker's database.
 * @param context The logger, the mount loader and the session settings.
 * @returns The sources, or the first failure.
 */
export async function prepare(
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
  const host = withSecrets(
    mounts.value,
    mountHost(environment, database, mounts.value, context.logger, workspace.projects),
  );
  if (!host.ok) return host;
  const sources = sourcesOf(mounts.value, host.value, workspace.projects, journalSkips(database));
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
