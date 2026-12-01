import { DEFAULT_PORT } from '@edgar/configuration';
import { err, ok, problem, type Environment, type Problem, type Result } from '@edgar/core';
import {
  checkConnections,
  checkDatabase,
  connectionBudget,
  type Check,
  type WorkspaceCheck,
} from '@edgar/doctor';
import type { Configuration } from '../configuration';
import { errors } from '../error';
import { startApi } from '../http/api';
import { startServer, startSocket } from '../http/server';
import type { DaemonEngine } from './context';
import { startDaemonEngine } from './engine';
import type { Logger } from './logger';
import { resolveProcesses, workerSettings } from './workers';

/** What one edgard process runs: `serve` the HTTP API and MCP, `work` the engine, `all` both, and `workers` prints the worker process count. */
export type Role = 'serve' | 'work' | 'all' | 'workers';

const roles = ['serve', 'work', 'all', 'workers'] as const satisfies readonly Role[];

/** What every role starts from. */
export interface RoleContext {
  readonly configuration: Configuration;
  readonly environment: Environment;
  readonly workspace: WorkspaceCheck;
  readonly logger: Logger;
  readonly fatal: (thrown: unknown) => void;
  readonly watchdog?: (() => Promise<void>) | undefined;
}

/** A started role: where it listens, when it does, and how to stop it. */
export interface Started {
  readonly url: string | undefined;
  readonly stop: () => Promise<void>;
}

/** Which part of a role did not start, and the codes or reasons why. */
export interface StartFailure {
  readonly part: 'engine' | 'api' | 'socket';
  readonly details: readonly string[];
}

/**
 * Reads the role from the command line; no argument is `all`, for one process on a laptop.
 * @param args The arguments after the script.
 * @returns The role, or `error_configuration_invalid` naming the role.
 */
export function parseRole(args: readonly string[]): Result<Role, Problem> {
  if (args.length === 0) return ok('all');
  const role = roles.find((candidate) => candidate === args[0]);
  if (args.length === 1 && role !== undefined) return ok(role);
  const reason = `expected one of ${roles.join(', ')}`;
  return err(problem(errors, 'error_configuration_invalid', { variable: 'role', reason }));
}

/**
 * Counts the worker processes a deployment runs, for the deploy script.
 * @param context The role context.
 * @returns The resolved `[workers] processes`.
 */
export function workerCount(context: Pick<RoleContext, 'workspace'>): number {
  return resolveProcesses(workerSettings(context.workspace.workspace).processes);
}

/**
 * Starts the API, the local socket when configured, and the HTTP server with its health checks.
 * @param context The role context.
 * @param engine The engine of this process, in the `all` role.
 * @param processes The worker processes the connection budget counts.
 * @returns The listening role, or the part that did not start.
 */
async function listen(
  context: RoleContext,
  engine: DaemonEngine | undefined,
  processes: number,
): Promise<Result<Started, StartFailure>> {
  const { configuration, environment, workspace, logger, fatal } = context;
  const api = await startApi(
    workspace.workspace,
    environment,
    logger,
    configuration.sessions?.runsRoot,
  );
  if (!api.ok) return err({ part: 'api', details: api.error.map((entry) => entry.code) });
  const local = api.value?.local;
  const path = configuration.socket;
  const socket =
    path === undefined || local === undefined
      ? ok(undefined)
      : startSocket({ path, ...local, fatal });
  if (!socket.ok) {
    await api.value?.stop();
    return err({ part: 'socket', details: [socket.error.code] });
  }
  const budget = connectionBudget(processes, workerSettings(workspace.workspace).slots);
  const checks = async (): Promise<readonly Check[]> => [
    ...workspace.checks,
    ...(await checkDatabase(workspace.workspace, environment)),
    ...(await checkConnections(workspace.workspace, environment, budget)),
    ...(engine === undefined ? [] : [engine.check()]),
  ];
  const port = configuration.port ?? workspace.workspace?.file.server.port ?? DEFAULT_PORT;
  const server = startServer({
    fatal,
    hostname: configuration.hostname,
    port,
    checks,
    ...api.value?.endpoints,
  });
  return ok({
    url: server.url.href,
    stop: async () => {
      await server.stop();
      await socket.value?.stop();
      await engine?.stop();
      await api.value?.stop();
    },
  });
}

/**
 * Starts the engine of this process.
 * @param context The role context.
 * @param processes The worker processes the deployment runs, which its started notice names.
 * @returns The engine, or its start failure.
 */
async function work(
  context: RoleContext,
  processes: number,
): Promise<Result<DaemonEngine, StartFailure>> {
  const { workspace, environment, configuration, logger, fatal, watchdog } = context;
  const engine = await startDaemonEngine(workspace.workspace, environment, configuration.release, {
    logger,
    fatal,
    watchdog,
    processes,
    sessions: configuration.sessions,
    web: configuration.web,
    publicAddress: configuration.publicAddress,
    timeZone: configuration.timeZone,
    watchdogKilled: configuration.watchdogKilled,
  });
  if (!engine.ok) return err({ part: 'engine', details: engine.error.map((entry) => entry.code) });
  const check = engine.value.check();
  return check.status === 'fail' ? err({ part: 'engine', details: [check.detail] }) : engine;
}

/**
 * Starts a role: `serve` never migrates or claims, `work` never listens, `all` does both in one process.
 * @param role The role; `workers` starts nothing.
 * @param context The role context.
 * @returns The started role, or the part that did not start.
 */
export async function startRole(
  role: Exclude<Role, 'workers'>,
  context: RoleContext,
): Promise<Result<Started, StartFailure>> {
  switch (role) {
    case 'serve':
      return listen(context, undefined, workerCount(context));
    case 'work': {
      const engine = await work(context, workerCount(context));
      return engine.ok ? ok({ url: undefined, stop: engine.value.stop }) : engine;
    }
    case 'all': {
      const engine = await work(context, 1);
      return engine.ok ? listen(context, engine.value, 1) : engine;
    }
    default:
      role satisfies never;
      throw new Error('unreachable');
  }
}
