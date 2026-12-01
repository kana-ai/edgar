import { markSeen, resolveMember } from '@edgar/access';
import { loadRegistry } from '@edgar/agents';
import { loadConfiguration, type Workspace } from '@edgar/configuration';
import { WorkspaceVariable } from '@edgar/contracts';
import {
  err,
  ok,
  workspaceMembership,
  type Authentication,
  type Environment,
  type ExtensionMount,
  type MembershipGate,
  type MountContext,
  type PersonalSender,
  type Problem,
  type Problems,
  type Result,
} from '@edgar/core';
import { createDatabase, defaultSessionLimits, type Database } from '@edgar/database';
import { databaseURLs, runDoctor } from '@edgar/doctor';
import { spendCapsOf } from '@edgar/engine';
import { resolveHostModule } from '@edgar/extensions';
import { parseConfiguration } from '../configuration';
import { createHandlers, type HandlerDependencies } from '../handlers';
import { variableNames } from '../handlers/extensions';
import type { Logger } from '../process/logger';
import { mountHost, withSecrets } from '../process/mounts';
import { vendorEnvironment } from '../sessions/proxy';
import { findOf, publicImages } from './evidence';
import { createMcp } from './mcp';
import { createPipeline } from './pipeline';
import { createLimiter } from './rate';

/** The API and tool endpoints of one listener. */
interface Endpoints {
  readonly api: (request: Request, address: string) => Promise<Response>;
  readonly mcp: (request: Request, address: string) => Promise<Response>;
}

/** The API of a running edgard: the endpoints behind sign-in with the public images, the same endpoints for the local socket, and how to close what they hold. */
export interface Api {
  readonly endpoints: Endpoints & { readonly pub: Endpoints['api'] };
  readonly local: Endpoints;
  readonly stop: () => Promise<void>;
}

/** Loads the code configuration; replaced in tests. */
export type LoadMounts = (
  root: string,
  environment: Environment,
) => Promise<Result<readonly ExtensionMount[], Problems>>;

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
 * Builds the authentication capability of every mount that provides one.
 * @param mounts The mounted extensions.
 * @param context The host context they are built with.
 * @returns The authentications in mount order, or every capability that failed to build.
 */
export function authenticationsOf(
  mounts: readonly ExtensionMount[],
  context: MountContext,
): Result<readonly Authentication[], Problems> {
  const built = mounts.flatMap((mount) => mount.authentication?.(context) ?? []);
  const problems: Problem[] = built.flatMap((result) => (result.ok ? [] : [result.error]));
  if (problems.length > 0) return err(problems);
  return ok(built.flatMap((result) => (result.ok ? [result.value] : [])));
}

/**
 * Builds the sign-in of the mounted extensions: every authentication, and the workspace's one membership gate.
 * @param mounts The mounted extensions.
 * @param context The host context they are built with.
 * @returns Both, or every capability that failed to build.
 */
function signInOf(
  mounts: readonly ExtensionMount[],
  context: MountContext,
): Result<
  {
    readonly authentications: readonly Authentication[];
    readonly gate: MembershipGate | undefined;
  },
  Problems
> {
  const authentications = authenticationsOf(mounts, context);
  if (!authentications.ok) return authentications;
  const gate = workspaceMembership(mounts, context);
  return gate.ok ? ok({ authentications: authentications.value, gate: gate.value }) : gate;
}

/**
 * Builds the personal sender of every mounted notifier that has one, in mount order, so a person can link Slack and test their email from the API; a notifier that fails to build is left out here, since the worker reports it.
 * @param mounts The mounted extensions.
 * @param context The API's host context.
 * @param database The database the email notifier remembers its sends in.
 * @param logger Where a notifier logs.
 * @returns The senders.
 */
function sendersOf(
  mounts: readonly ExtensionMount[],
  context: MountContext,
  database: Database,
  logger: Logger,
): readonly PersonalSender[] {
  const host = { ...mountHost(context.environment, database, mounts, logger), ...context };
  return mounts.flatMap((mount) => {
    const built = mount.notifier?.(host);
    return built?.ok === true && built.value.personal !== undefined ? [built.value.personal] : [];
  });
}

/**
 * Builds what the settings, doctor, extensions, agent and credential handlers read: the workspace root, its mounts, the doctor run on the same workspace, its agent registry with the skills edgar.toml forces, the key that seals members' credentials, the fetch that tests them, the model variables as the proxy resolves them with the last test of each, the cap of one Chat answer, the money caps of the UTC day and month from `[limits]`, and the variables the configuration declares by name (the database's, the secret key, the model keys and each mount's) with the variables edgard started with, for Settings to say which are set.
 * shortcut: the doctor gets the merged workspace variables, so a .env variable reads as coming from the process; pass the process's own variables when startApi takes them.
 * @param workspace The loaded workspace.
 * @param environment The workspace's variables.
 * @param mounts The mounted extensions.
 * @returns The workspace part of the handler dependencies.
 */
function workspaceDependencies(
  workspace: Workspace,
  environment: Environment,
  mounts: readonly ExtensionMount[],
): Pick<
  HandlerDependencies,
  | 'root'
  | 'mounts'
  | 'runDoctor'
  | 'loadAgents'
  | 'forcedSkills'
  | 'secretKey'
  | 'upstream'
  | 'modelVariables'
  | 'keyChecks'
  | 'chatAnswerUsd'
  | 'spendCaps'
  | 'variables'
  | 'environment'
> {
  const forced = workspace.file.agents.skills;
  const { database } = workspace.file;
  return {
    root: workspace.root,
    mounts,
    runDoctor: () => runDoctor(workspace.root, environment, resolveHostModule),
    loadAgents: () => loadRegistry(workspace.root, { forced }),
    forcedSkills: forced,
    secretKey: environment['EDGAR_SECRET_KEY'],
    upstream: (url, init) => fetch(url, init),
    modelVariables: vendorEnvironment(mounts, environment),
    keyChecks: new Map(),
    chatAnswerUsd: workspace.file.limits.chat_answer_usd,
    spendCaps: spendCapsOf(workspace.file.limits),
    variables: [
      database.url_variable,
      database.application_url_variable,
      'EDGAR_SECRET_KEY',
      ...WorkspaceVariable.options,
      ...mounts.flatMap(variableNames),
    ],
    environment,
  };
}

/**
 * Resolves the member of each signed-in request and records that they used EDGAR; a failed record is logged and never fails the request.
 * @param database The typed database.
 * @param access The parsed `[access]` section.
 * @param gate The workspace's membership gate, when an extension provides one.
 * @param logger The logger.
 * @returns The pipeline's member lookup.
 */
function membersOf(
  database: Database,
  access: Parameters<typeof resolveMember>[2],
  gate: MembershipGate | undefined,
  logger: Logger,
) {
  return async (identity: Parameters<typeof resolveMember>[1]) => {
    const found = await resolveMember(database, identity, access, gate);
    if (!found.ok) return found;
    const seen = await markSeen(database, found.value.id);
    if (!seen.ok) logger.log('warn', 'member_seen_failed', { code: seen.error.code });
    return found;
  };
}

/**
 * Builds the API and tool endpoints of one listener.
 * @param options The pipeline's options.
 * @returns The endpoints.
 */
function endpointsOf(options: Parameters<typeof createPipeline>[0]): Endpoints {
  return { api: createPipeline(options), mcp: createMcp({ ...options, version: '2' }) };
}

/**
 * Builds the public images route, over the runs folder when this server has one, with its own limit per client address.
 * @param database The server's database.
 * @param runsRoot The runs folder, when the sessions are configured.
 * @returns The endpoint.
 */
function publicOf(database: Database, runsRoot: string | undefined): Endpoints['api'] {
  return publicImages({
    files: runsRoot === undefined ? {} : { runsRoot },
    find: findOf(database),
    limiter: createLimiter({ limit: 600, windowMs: 60_000 }),
  });
}

/**
 * Starts the API on a workspace: its database, the sign-in of its mounted extensions, the read handlers, `/v1`, `/mcp` and the public images.
 * @param workspace The loaded workspace, or undefined when it did not load.
 * @param environment The workspace's variables.
 * @param logger Where refusals and internal errors are logged.
 * @param runsRoot The runs folder the run file handlers read from, when the sessions are configured.
 * @param load Loads the mounted extensions.
 * @returns The API, undefined when the workspace or its database URL is missing (the health checks say why), or the configuration's problems.
 */
export async function startApi(
  workspace: Workspace | undefined,
  environment: Environment,
  logger: Logger,
  runsRoot?: string,
  load: LoadMounts = loadMounts,
): Promise<Result<Api | undefined, Problems>> {
  if (workspace === undefined) return ok(undefined);
  const urls = databaseURLs(workspace, environment);
  if (!urls.ok) return ok(undefined);
  const mounts = await load(workspace.root, environment);
  if (!mounts.ok) return mounts;
  const fetcher = (target: string, init: RequestInit) => fetch(target, init);
  const context = withSecrets(mounts.value, { environment, fetch: fetcher });
  if (!context.ok) return context;
  const signIn = signInOf(mounts.value, context.value);
  if (!signIn.ok) return signIn;
  const configuration = parseConfiguration(environment);
  if (!configuration.ok) return configuration;
  const database = createDatabase({ url: urls.value.application, ...defaultSessionLimits });
  const access = workspace.file.access;
  const options = {
    access: {
      authentications: signIn.value.authentications,
      members: membersOf(database, access, signIn.value.gate, logger),
      refused: (refusal: Problem) => {
        logger.log('warn', 'refused', { code: refusal.code });
      },
    },
    handlers: createHandlers({
      database,
      release: configuration.value.release,
      publicAddress: configuration.value.publicAddress,
      access,
      senders: sendersOf(mounts.value, context.value, database, logger),
      ...(runsRoot === undefined ? {} : { runsRoot }),
      ...workspaceDependencies(workspace, environment, mounts.value),
    }),
    limits: {
      failures: createLimiter({ limit: 60, windowMs: 60_000 }),
      member: createLimiter({ limit: 600, windowMs: 60_000 }),
    },
    log: logger,
    maxBodyBytes: 64 * 1024,
  };
  return ok({
    endpoints: { ...endpointsOf(options), pub: publicOf(database, runsRoot) },
    local: endpointsOf({ ...options, local: true }),
    stop: () => database.destroy(),
  });
}
