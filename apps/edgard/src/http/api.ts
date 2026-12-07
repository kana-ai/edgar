import { markSeen, resolveMember } from '@edgar/access';
import { loadRegistry } from '@edgar/agents';
import { loadConfiguration, type Workspace } from '@edgar/configuration';
import {
  err,
  ok,
  workspaceMembership,
  type Authentication,
  type Environment,
  type ExtensionMount,
  type Feeder,
  type MembershipGate,
  type MountContext,
  type PersonalSender,
  type Problem,
  type Problems,
  type Result,
  type Tracker,
} from '@edgar/core';
import { createDatabase, defaultSessionLimits, type Database } from '@edgar/database';
import { databaseURLs, runDoctor } from '@edgar/doctor';
import { spendCapsOf } from '@edgar/engine';
import { resolveHostModule } from '@edgar/extensions';
import { mountedProviders, redactor } from '@edgar/runtime';
import { parseConfiguration } from '../configuration';
import { createHandlers, type HandlerDependencies } from '../handlers';
import { createFindName } from '../handlers/access';
import { variableNames } from '../handlers/extensions';
import { workspaceKeysOf } from '../handlers/keys';
import { logSearchesOf } from '../handlers/logs';
import { createFindShare, createShare, createUnshare, shareSecrets } from '../handlers/shares';
import {
  createConnectionsAllow,
  createConnectionsCheck,
  createGrantStore,
} from '../handlers/grants';
import { createFindToken, createTokenAuthentication } from '../handlers/tokens';
import { createWrite, createWriting } from '../handlers/writings';
import { secretsOf } from '../cards/ports';
import type { Logger } from '../process/logger';
import { mountHost, withSecrets } from '../process/mounts';
import { providerEnvironment } from '../sessions/proxy';
import { findOf, publicImages } from './evidence';
import { extensionEntries, serveExtensions, type ExtensionServing } from './extension';
import { createMcp } from './mcp';
import { createOauth, resourceMetadataOf } from './oauth';
import { createPipeline, type Handlers, type PipelineOptions } from './pipeline';
import { createLimiter } from './rate';
import { publicShares } from './shares';

/** The API and tool endpoints of one listener. */
interface Endpoints {
  readonly api: (request: Request, address: string) => Promise<Response>;
  readonly mcp: (request: Request, address: string) => Promise<Response>;
}

/** The API of a running edgard: the endpoints behind sign-in with the public images and, when on, the OAuth endpoints, the same endpoints for the local socket, and how to close what they hold. */
export interface Api {
  readonly endpoints: Endpoints & {
    readonly pub: Endpoints['api'];
    readonly oauth?: Endpoints['api'];
  };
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
  const host = { ...mountHost(context.environment, database, mounts, logger, []), ...context };
  return mounts.flatMap((mount) => {
    const built = mount.notifier?.(host);
    return built?.ok === true && built.value.personal !== undefined ? [built.value.personal] : [];
  });
}

/**
 * Builds the feeder of each mount that tells who has a card, so a retry reads whether its card is still EDGAR's; a mount whose feeder does not build or cannot tell is left out.
 * @param mounts The mounted extensions.
 * @param context The API's host context.
 * @param database The API's database.
 * @param logger The API's log.
 * @returns The feeders, by mount id.
 */
function feedersOf(
  mounts: readonly ExtensionMount[],
  context: MountContext,
  database: Database,
  logger: Logger,
): ReadonlyMap<string, { readonly feeder: Feeder }> {
  const host = { ...mountHost(context.environment, database, mounts, logger, []), ...context };
  return new Map(
    mounts.flatMap((mount) => {
      const built = mount.feeder?.(host);
      return built?.ok === true && built.value.assignees !== undefined
        ? [[mount.mountId, { feeder: built.value }] as const]
        : [];
    }),
  );
}

/**
 * Builds the tracker of each mount with the API's host context, for the refresh of filed cards' text; a mount whose tracker fails to build is left out, as the worker logs it.
 * @param mounts The mounted extensions.
 * @param context The API's host context.
 * @param database The API's database.
 * @param logger The API's log.
 * @returns The trackers, by mount id.
 */
function trackersOf(
  mounts: readonly ExtensionMount[],
  context: MountContext,
  database: Database,
  logger: Logger,
): ReadonlyMap<string, Tracker> {
  const host = { ...mountHost(context.environment, database, mounts, logger, []), ...context };
  return new Map(
    mounts.flatMap((mount) => {
      const built = mount.tracker?.(host);
      return built?.ok === true ? [[mount.mountId, built.value] as const] : [];
    }),
  );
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
  | 'providers'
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
    providers: mountedProviders(mounts),
    modelVariables: providerEnvironment(mounts, environment, mountedProviders(mounts)),
    keyChecks: new Map(),
    chatAnswerUsd: workspace.file.limits.chat_answer_usd,
    spendCaps: spendCapsOf(workspace.file.limits),
    variables: [
      database.url_variable,
      database.application_url_variable,
      'EDGAR_SECRET_KEY',
      ...workspaceKeysOf(mountedProviders(mounts)).map((key) => key.variable),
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
 * Builds the API and tool endpoints of one listener; only `/mcp` also takes personal access tokens, after the extensions' sign-in, so `/v1` never does and a request with no token is refused as before. `/mcp` counts failed sign-ins in a limiter of its own, and only after a sign-in fails, since every caller behind the proxy shares one address: junk tokens on `/mcp` never block `/v1` or a valid token.
 * @param options The pipeline's options.
 * @param tokens The sign-in of personal access tokens.
 * @param resourceMetadata The protected resource metadata a refused `/mcp` sign-in names, when OAuth is on.
 * @returns The endpoints.
 */
export function endpointsOf(
  options: PipelineOptions,
  tokens: Authentication,
  resourceMetadata?: string,
): Endpoints {
  const authentications = [...options.access.authentications, tokens];
  const failures = createLimiter({ limit: 60, windowMs: 60_000 });
  return {
    api: createPipeline(options),
    mcp: createMcp({
      ...options,
      access: { ...options.access, authentications },
      limits: { ...options.limits, failures },
      blockedSignIn: tokens,
      version: '2',
      resourceMetadata,
    }),
  };
}

/**
 * Builds the public routes, each with its own limit per client address: the shared texts under `/pub/x/`, and the images over the runs folder when this server has one.
 * @param database The server's database.
 * @param runsRoot The runs folder, when the sessions are configured.
 * @param secrets The workspace's secret values, which no shared page shows.
 * @returns The endpoint.
 */
function publicOf(
  database: Database,
  runsRoot: string | undefined,
  secrets: readonly string[],
  mounts: readonly ExtensionMount[],
): Endpoints['api'] {
  const images = publicImages({
    files: runsRoot === undefined ? {} : { runsRoot },
    find: findOf(database),
    limiter: createLimiter({ limit: 600, windowMs: 60_000 }),
  });
  const shares = publicShares({
    find: createFindShare({
      database,
      secrets,
      mounts: new Set(mounts.map((mount) => mount.mountId)),
    }),
    limiter: createLimiter({ limit: 600, windowMs: 60_000 }),
  });
  return (request, address) =>
    new URL(request.url).pathname.startsWith('/pub/x/')
      ? shares(request, address)
      : images(request, address);
}

/** What a started API holds: the workspace, its variables, mounts and host context, the database, the log and the service configuration. */
interface Held {
  readonly workspace: Workspace;
  readonly environment: Environment;
  readonly mounts: readonly ExtensionMount[];
  readonly context: MountContext;
  readonly database: Database;
  readonly logger: Logger;
  readonly configuration: {
    readonly release: string;
    readonly publicAddress: string | undefined;
    readonly web: string | undefined;
  };
}

/**
 * Builds what the handlers need from what the API holds; the log search tools are built with the API's host context, and their answers are redacted of the same secrets no shared page shows.
 * @param api What the API holds.
 * @param runsRoot The runs folder, when the sessions are configured.
 * @returns The handler dependencies.
 */
function handlerDependencies(api: Held, runsRoot: string | undefined): HandlerDependencies {
  const { workspace, environment, mounts, database, logger, configuration } = api;
  const declared = workspaceDependencies(workspace, environment, mounts);
  const host = {
    ...mountHost(environment, database, mounts, logger, workspace.projects),
    ...api.context,
  };
  return {
    database,
    release: configuration.release,
    publicAddress: configuration.publicAddress,
    access: workspace.file.access,
    senders: sendersOf(mounts, api.context, database, logger),
    logSearches: logSearchesOf(workspace.projects, mounts, host),
    redact: redactor(shareSecrets(environment, declared.variables)),
    feeders: feedersOf(mounts, api.context, database, logger),
    trackers: trackersOf(mounts, api.context, database, logger),
    outwardSecrets: secretsOf(environment),
    ...(runsRoot === undefined ? {} : { runsRoot }),
    ...declared,
  };
}

/**
 * Builds the extension routes once with the API's host context, and their ports over the API's database: writing runs, shared texts and the caller's name; and the public endpoint, which serves the shared texts and run images.
 * @param api What the API holds: the workspace, its variables, mounts and host context, the database, the log and the service configuration.
 * @param runsRoot The runs folder, when the sessions are configured.
 * @returns The routes with their ports, and the public endpoint.
 */
function servingOf(
  api: Held,
  runsRoot: string | undefined,
): { readonly serving: ExtensionServing; readonly pub: Endpoints['api'] } {
  const { workspace, environment, mounts, database, logger } = api;
  const { release, publicAddress } = api.configuration;
  const host = {
    ...mountHost(environment, database, mounts, logger, workspace.projects),
    ...api.context,
  };
  const declared = workspaceDependencies(workspace, environment, mounts).variables;
  const secrets = shareSecrets(environment, declared);
  const { limits } = workspace.file;
  const serving = {
    entries: extensionEntries(mounts, host, logger),
    name: createFindName(database),
    write: createWrite({ database, release, writeUsd: limits.write_usd ?? limits.chat_answer_usd }),
    writing: createWriting({ database }),
    share: createShare({ database, publicAddress, secrets }),
    unshare: createUnshare({ database }),
  };
  return { serving, pub: publicOf(database, runsRoot, secrets, mounts) };
}

/**
 * Builds the API and tool endpoints of one listener, with the extension routes behind the core ones.
 * @param options The pipeline's options.
 * @param serving The extension routes and their ports.
 * @param tokens The sign-in of personal access tokens, for `/mcp`.
 * @param oauth OAuth, when it is on, whose metadata a refused `/mcp` sign-in names.
 * @returns The endpoints.
 */
function servedOf(
  options: PipelineOptions,
  serving: ExtensionServing,
  tokens: Authentication,
  oauth?: Oauth,
): Endpoints {
  const fallback = serveExtensions(serving, options);
  return endpointsOf({ ...options, fallback }, tokens, oauth?.resourceMetadata);
}

/** OAuth for MCP clients: the public endpoints, the console's two connection routes, and the metadata a refused `/mcp` sign-in names. */
interface Oauth {
  readonly endpoints: { readonly oauth: Endpoints['api'] };
  readonly handlers: Pick<Handlers, 'connectionsCheck' | 'connectionsAllow'>;
  readonly resourceMetadata: string;
}

/**
 * Builds OAuth for MCP clients when edgard knows where both it and the console are reached; registering is limited to 30 a minute, and the token and revocation endpoints to 300 a minute together, per client address.
 * @param api What the API holds.
 * @param maxBodyBytes The largest body accepted.
 * @returns OAuth, or undefined when EDGAR_PUBLIC_URL or EDGAR_WEB_URL is not set.
 */
function oauthOf(api: Held, maxBodyBytes: number): Oauth | undefined {
  const { publicAddress, web } = api.configuration;
  if (publicAddress === undefined || web === undefined) return undefined;
  const store = createGrantStore(api.database);
  const connections = { store, issuer: publicAddress };
  const limits = {
    register: createLimiter({ limit: 30, windowMs: 60_000 }),
    token: createLimiter({ limit: 300, windowMs: 60_000 }),
  };
  return {
    endpoints: {
      oauth: createOauth({ publicAddress, web, store, limits, log: api.logger, maxBodyBytes }),
    },
    handlers: {
      connectionsCheck: createConnectionsCheck(connections),
      connectionsAllow: createConnectionsAllow(connections),
    },
    resourceMetadata: resourceMetadataOf(publicAddress),
  };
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
  const held: Held = {
    workspace,
    environment,
    mounts: mounts.value,
    context: context.value,
    database,
    logger,
    configuration: configuration.value,
  };
  const oauth = oauthOf(held, 64 * 1024);
  const options = {
    access: {
      authentications: signIn.value.authentications,
      members: membersOf(database, workspace.file.access, signIn.value.gate, logger),
      refused: (refusal: Problem) => logger.log('warn', 'refused', { code: refusal.code }),
    },
    handlers: { ...createHandlers(handlerDependencies(held, runsRoot)), ...oauth?.handlers },
    limits: {
      failures: createLimiter({ limit: 60, windowMs: 60_000 }),
      member: createLimiter({ limit: 600, windowMs: 60_000 }),
    },
    log: logger,
    maxBodyBytes: 64 * 1024,
  };
  const { serving, pub } = servingOf(held, runsRoot);
  const tokens = createTokenAuthentication(createFindToken(database, logger));
  return ok({
    endpoints: { ...servedOf(options, serving, tokens, oauth), pub, ...oauth?.endpoints },
    local: servedOf({ ...options, local: true }, serving, tokens),
    stop: () => database.destroy(),
  });
}
