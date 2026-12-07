import {
  mountVariables,
  ok,
  type Environment,
  type ExtensionMount,
  type MicroUsd,
  type Problem,
  type Result,
  type RunId,
  type SessionId,
} from '@edgar/core';
import type { AgentRequest } from '@edgar/engine';
import {
  memberCredentials,
  rotatingStore,
  type CredentialStore,
  type ModelProvider,
  type ModuleCall,
  type ProxyOptions,
  type ProxySession,
  type Renewals,
  type Rests,
  type Spend,
  type Usage,
  type WorkspaceCredential,
} from '@edgar/runtime';
import type { Database } from '@edgar/database';
import type { KeyObject } from 'node:crypto';
import type { Logger } from '../process/logger';
import { tellRefused } from './refused';

/** The largest upstream body the proxy meters, in bytes. */
const bodyLimit = 16_777_216;

/** A session the proxy serves: the run it spends from, the request its usage is recorded for, and the run's spend when it opened. */
interface Holder {
  readonly runId: RunId;
  readonly record: AgentRequest['record'];
  readonly opened: number;
}

/** What registering a session with the proxy needs. */
interface ProxyEntry {
  readonly runId: RunId;
  readonly sessionId: SessionId;
  readonly model: string;
  readonly capMicroUsd: MicroUsd;
  readonly record: AgentRequest['record'];
}

/** The worker's one model proxy: session tokens in and out, the providers it serves and the base URL of a provider's clients, the secrets to redact, and a stop. */
export interface ModelProxy {
  readonly register: (entry: ProxyEntry) => Promise<Result<string, Problem>>;
  readonly revoke: (token: string) => void;
  readonly tokenOf: (sessionId: string) => string | undefined;
  /** The session's module token, which only the module server takes. */
  readonly moduleTokenOf: (sessionId: string) => string | undefined;
  readonly providers: readonly ModelProvider[];
  readonly baseUrl: (provider: Pick<ModelProvider, 'base'>) => string;
  readonly secrets: () => readonly string[];
  readonly stop: () => Promise<void>;
}

/** Starts the proxy server on loopback; edgard passes the runtime's `startProxy`, tests a fake. */
type Serve = (
  options: ProxyOptions,
  port: number,
) => { readonly port: number; readonly stop: () => Promise<void> };

/** Member credentials: the database they are stored in, the key that seals them, and every value seen so far, which the proxy redacts. */
export interface MemberKeys {
  readonly database: Database;
  readonly key: KeyObject;
  readonly seen: Set<string>;
}

/** What the worker proxy is built from: the model providers of the mounted runtimes, among the rest; without member keys, every session uses the workspace keys. */
export interface ProxyDependencies {
  readonly members?: MemberKeys;
  readonly environment: Environment;
  readonly providers: readonly ModelProvider[];
  readonly spendOf: (runId: RunId) => Promise<Result<number, Problem>>;
  readonly upstream: (url: string, init: RequestInit) => Promise<Response>;
  readonly priced: (model: string) => boolean;
  readonly logger: Logger;
  readonly serve: Serve;
  readonly port: number;
  /** Answers the GET requests under `/modules/<session token>/`, such as the Go module server; without it they are refused. */
  readonly modules?: (path: string, call: ModuleCall) => Promise<Response>;
}

/** The sessions the proxy knows: by token, the token by session id, the same for module tokens, what each session stands for, and the rests of workspace subscription tokens and the renewals of ChatGPT logins, shared by every session of the worker. */
interface Sessions {
  readonly byToken: Map<string, ProxySession>;
  readonly tokens: Map<string, string>;
  readonly byModuleToken: Map<string, ProxySession>;
  readonly moduleTokens: Map<string, string>;
  readonly holders: WeakMap<ProxySession, Holder>;
  readonly rests: Rests;
  readonly renewals: Renewals;
}

/**
 * Resolves each model provider's key and subscription token variables through the mounts that declare them, so a variable a mount maps to another name is read under that name; one no mount declares is read under its own name.
 * @param mounts The mounted extensions.
 * @param environment The workspace's variables.
 * @param providers The model providers of the mounted runtimes.
 * @returns The variables, with each provider's keys resolved.
 */
export function providerEnvironment(
  mounts: readonly Pick<ExtensionMount, 'definition' | 'environment'>[],
  environment: Environment,
  providers: readonly ModelProvider[],
): Environment {
  const declared = mounts.flatMap((mount) =>
    Object.entries(mountVariables(mount.definition, mount.environment ?? {}, environment)),
  );
  const names = providers.flatMap(({ variables }) => [
    variables.apiKey,
    ...variables.subscriptions,
  ]);
  const resolved = names.map((variable): [string, string | undefined] => [
    variable,
    declared.find(([name, value]) => name === variable && value !== undefined)?.[1] ??
      environment[variable],
  ]);
  return { ...environment, ...Object.fromEntries(resolved) };
}

/**
 * Reads the workspace credentials of an upstream host, in order: each distinct subscription token of its provider, then the provider's API key.
 * @param environment The workspace's variables.
 * @param providers The model providers of the mounted runtimes.
 * @param host The upstream host.
 * @returns The credentials, none when nothing is set or no provider reaches the host.
 */
function workspaceCredentials(
  environment: Environment,
  providers: readonly ModelProvider[],
  host: string,
): readonly WorkspaceCredential[] {
  const provider = providers.find((entry) => entry.host === host);
  if (provider === undefined) return [];
  const { subscriptions, apiKey } = provider.variables;
  const tokens = subscriptions.flatMap((name) => (environment[name] ?? '').split(/[,\n]/));
  const key = environment[apiKey] ?? '';
  return [
    ...[...new Set(tokens.map((token) => token.trim()))]
      .filter((token) => token !== '')
      .map((value): WorkspaceCredential => ({ kind: 'subscription', value })),
    ...(key === '' ? [] : [{ kind: 'api_key', value: key } satisfies WorkspaceCredential]),
  ];
}

/**
 * Builds the store of workspace credentials alone, for a worker without member credentials or a session the proxy does not hold.
 * @param environment The workspace's variables.
 * @param providers The model providers of the mounted runtimes.
 * @param rests The worker's rests of workspace subscription tokens.
 * @returns The store.
 */
function workspaceStore(
  environment: Environment,
  providers: readonly ModelProvider[],
  rests: Rests,
): CredentialStore {
  return rotatingStore({
    candidates: () => Promise.resolve(ok([])),
    workspace: (host) => workspaceCredentials(environment, providers, host),
    limitsOf: (host) => providers.find((provider) => provider.host === host)?.limits,
    mark: () => Promise.resolve(ok(undefined)),
    renew: (_host, _id, login) => Promise.resolve(ok(login)),
    renewals: new Map(),
    paid: () => Promise.resolve(ok(undefined)),
    lost: () => undefined,
    seen: new Set(),
    rests,
    now: () => Date.now(),
  });
}

/**
 * Reads a session's spend: what the run spent since the session opened, and the run's total; a session the proxy does not hold or a spend it cannot read counts as spent, so the call is stopped.
 * @param dependencies The spend reader.
 * @param holder The session.
 * @returns The spend.
 */
async function spendOf(
  dependencies: ProxyDependencies,
  holder: Holder | undefined,
): Promise<Spend> {
  const read = holder === undefined ? undefined : await dependencies.spendOf(holder.runId);
  if (holder === undefined || read === undefined || !read.ok)
    return { session: Number.POSITIVE_INFINITY, run: Number.POSITIVE_INFINITY };
  return { session: read.value - holder.opened, run: read.value };
}

/**
 * Records a call's usage through the request its session was opened for; a refusal is logged by code.
 * @param logger Where a refusal goes.
 * @param holder The session.
 * @param call The session id, the proxy's request key and the usage.
 * @returns Once recorded.
 */
async function recordUsage(
  logger: Logger,
  holder: Holder | undefined,
  call: { readonly sessionId: string; readonly requestKey: string; readonly usage: Usage },
): Promise<void> {
  if (holder === undefined) throw new Error(`the proxy holds no session ${call.sessionId}`);
  const recorded = await holder.record(call.requestKey, call.usage);
  if (!recorded.ok)
    logger.log('error', 'usage not recorded', {
      session: call.sessionId,
      requestKey: call.requestKey,
      code: recorded.error.code,
    });
}

/**
 * Makes a 256-bit token.
 * @returns The token, in base64url.
 */
function newToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
}

/**
 * Registers a session: reads the run's spend as its starting point, then issues a 256-bit token for it, and a 256-bit module token.
 * @param dependencies The spend reader.
 * @param sessions The sessions the proxy knows.
 * @param entry The session.
 * @returns The token, or why the run's spend could not be read.
 */
async function register(
  dependencies: ProxyDependencies,
  sessions: Sessions,
  entry: ProxyEntry,
): Promise<Result<string, Problem>> {
  const opened = await dependencies.spendOf(entry.runId);
  if (!opened.ok) return opened;
  const token = newToken();
  const moduleToken = newToken();
  const session: ProxySession = {
    sessionId: entry.sessionId,
    model: entry.model,
    ended: false,
    sessionCapMicroUsd: entry.capMicroUsd,
    runCapMicroUsd: null,
  };
  sessions.byToken.set(token, session);
  sessions.tokens.set(entry.sessionId, token);
  sessions.byModuleToken.set(moduleToken, session);
  sessions.moduleTokens.set(entry.sessionId, moduleToken);
  sessions.holders.set(session, { runId: entry.runId, record: entry.record, opened: opened.value });
  return ok(token);
}

/**
 * Builds each session's store: the requester's stored subscriptions (Claude tokens and ChatGPT logins), then the workspace's tokens, then the requester's API keys, the workspace key last; a provider that refuses or limits one of the requester's own tells them, as they chose.
 * @param dependencies The worker's environment and logger.
 * @param members The member credentials.
 * @param sessions The sessions the proxy knows and the worker's rests.
 * @returns The store of a session; one the proxy does not hold gets the workspace credentials only.
 */
function memberStoreOf(
  dependencies: ProxyDependencies,
  members: MemberKeys,
  sessions: Sessions,
): (session: ProxySession) => CredentialStore {
  const workspace = workspaceStore(
    dependencies.environment,
    dependencies.providers,
    sessions.rests,
  );
  return (session) => {
    const holder = sessions.holders.get(session);
    if (holder === undefined) return workspace;
    return memberCredentials({
      ...members,
      runId: holder.runId,
      sessionId: session.sessionId,
      providerOf: (host) => dependencies.providers.find((entry) => entry.host === host),
      workspace: (host) =>
        workspaceCredentials(dependencies.environment, dependencies.providers, host),
      upstream: dependencies.upstream,
      renewals: sessions.renewals,
      rests: sessions.rests,
      told: (open, marked) => tellRefused(open, marked, dependencies.providers),
      lost: (failure) => {
        dependencies.logger.log('error', 'credential not updated', {
          session: session.sessionId,
          code: failure.code,
        });
      },
    });
  };
}

/**
 * Builds the proxy's options over the sessions it knows.
 * @param dependencies The worker's environment, spend reader, upstream, prices and logger.
 * @param sessions The sessions the proxy knows.
 * @returns The options.
 */
function proxyOptions(dependencies: ProxyDependencies, sessions: Sessions): ProxyOptions {
  const { logger } = dependencies;
  return {
    routes: dependencies.providers,
    sessionOf: (token) => sessions.byToken.get(token),
    spendOf: (session) => spendOf(dependencies, sessions.holders.get(session)),
    credentials: workspaceStore(dependencies.environment, dependencies.providers, sessions.rests),
    ...(dependencies.members === undefined
      ? {}
      : { credentialsOf: memberStoreOf(dependencies, dependencies.members, sessions) }),
    upstream: dependencies.upstream,
    priced: dependencies.priced,
    record: (session, requestKey, usage) =>
      recordUsage(logger, sessions.holders.get(session), {
        sessionId: session.sessionId,
        requestKey,
        usage,
      }),
    refused: (session, refusal) => {
      logger.log('warn', 'proxy refused', {
        session: session.sessionId,
        code: refusal.code,
        reason: refusal.message,
      });
    },
    lost: (requestKey, reason) => {
      logger.log('error', 'usage lost', { requestKey, reason });
    },
    bodyLimit,
    ...(dependencies.modules === undefined
      ? {}
      : {
          modules: {
            sessionOf: (token: string) => sessions.byModuleToken.get(token),
            serve: dependencies.modules,
          },
        }),
  };
}

/**
 * Starts the worker's one model proxy on loopback: session tokens map to sessions, usage is recorded through each session's request, and the real credentials come from members' stored ones and the workspace environment, subscription tokens before API keys.
 * @param dependencies The environment, spend reader, upstream, prices, logger, server and port.
 * @returns The proxy.
 */
export function startModelProxy(dependencies: ProxyDependencies): ModelProxy {
  const sessions: Sessions = {
    byToken: new Map(),
    tokens: new Map(),
    byModuleToken: new Map(),
    moduleTokens: new Map(),
    holders: new WeakMap(),
    rests: new Map(),
    renewals: new Map(),
  };
  const server = dependencies.serve(proxyOptions(dependencies, sessions), dependencies.port);
  return {
    register: (entry) => register(dependencies, sessions, entry),
    revoke: (token) => {
      const session = sessions.byToken.get(token);
      sessions.byToken.delete(token);
      if (session === undefined) return;
      sessions.tokens.delete(session.sessionId);
      sessions.byModuleToken.delete(sessions.moduleTokens.get(session.sessionId) ?? '');
      sessions.moduleTokens.delete(session.sessionId);
    },
    tokenOf: (sessionId) => sessions.tokens.get(sessionId),
    moduleTokenOf: (sessionId) => sessions.moduleTokens.get(sessionId),
    providers: dependencies.providers,
    baseUrl: (provider) => `http://127.0.0.1:${server.port}${provider.base}`,
    secrets: () => [
      ...new Set([
        ...dependencies.providers.flatMap(({ host }) =>
          workspaceCredentials(dependencies.environment, dependencies.providers, host).map(
            ({ value }) => value,
          ),
        ),
        ...(dependencies.members?.seen ?? []),
        ...sessions.moduleTokens.values(),
      ]),
    ],
    stop: () => server.stop(),
  };
}
