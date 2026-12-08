import {
  loadProjectSkills,
  loadRegistry,
  resolveModes,
  runModes,
  type ModeTable,
  type Registry,
  type SkillCatalog,
} from '@edgar/agents';
import { cardWorkflow, knobProblems, stageProblems } from '@edgar/extension-workflows';
import { repositoryPrivate, type Project, type Workspace } from '@edgar/configuration';
import {
  describeThrown,
  err,
  fromThrowing,
  ok,
  problem,
  runId as runIdSchema,
  type Environment,
  type Forge,
  type ExtensionMount,
  type LogSource,
  type MountedTool,
  type Problem,
  type Problems,
  type Result,
  type RunId,
} from '@edgar/core';
import { transaction, type Database } from '@edgar/database';
import { replaying, type AgentPort } from '@edgar/engine';
import {
  credentialSecrets,
  defineRuntime,
  gitPortFor,
  pause,
  readHostFacts,
  slots,
  startGuard,
  startProxy,
  type GitPortOptions,
  type RuntimeAdapter,
  type SandboxContract,
  type UnitLimits,
  mountedProviders,
  registryTunnelOf,
  sealingKey,
  startTunnel,
  type DeclaredCheck,
} from '@edgar/runtime';
import { chmodSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { SessionSettings } from '../configuration';
import { errors } from '../error';
import { hostEffects, releaseSlot, type HostDependencies } from '../sessions/host';
import type { RunEnvironments } from '../cards/environments';
import { goModuleServer, type GoModuleContext } from '../cards/modules';
import { freshMirrors, goModCache, projectCaches, type Mirror } from '../cards/toolchains';
import { unofferedTools } from '../sessions/desk';
import { judgedReviewer } from '../sessions/judge';
import type { ProjectLog } from '../sessions/logs';
import type { PortDependencies, RunAccess } from '../sessions/opening';
import { createAgentPort } from '../sessions/port';
import {
  startModelProxy,
  providerEnvironment,
  type MemberKeys,
  type ModelProxy,
} from '../sessions/proxy';
import { warningsOf, type Logger } from './logger';

/** What one session unit may use on the host. */
const unitLimits: UnitLimits = {
  memoryMaxBytes: 6 * 1024 ** 3,
  tasksMax: 1024,
  runtimeMaxSeconds: 14_400,
};

/** Edgar's own runtime until a worker configures its model: every session on it is refused with a typed problem. */
const unconfiguredEdgar: RuntimeAdapter = defineRuntime({
  name: 'edgar',
  capabilities: { resume: false, preToolHook: true, osSandboxOnly: false },
  create: () => err(problem(errors, 'error_session_runtime_unconfigured', { agent: 'edgar' })),
});

/** What the sessions of a worker are built from: the workspace, its variables, the database, the mounts, the forges whose sign-in git uses, the logger, the runs' slot environments and the log sources the `[[investigate]]` entries read, by mount id. */
export interface SessionContext {
  readonly workspace: Workspace;
  readonly environment: Environment;
  readonly database: Database;
  readonly mounts: readonly ExtensionMount[];
  readonly forges: ReadonlyMap<string, Forge>;
  readonly logger: Logger;
  readonly environments: RunEnvironments;
  readonly logs: ReadonlyMap<string, LogSource>;
  readonly tools: readonly MountedTool[];
  /** The workspace's secret values that no tool call may carry out or answer. */
  readonly secrets: readonly string[];
}

/** The part of a project that names its log sources: its name, its repositories and its `[[investigate]]` entries. */
type LoggedProject = {
  readonly file: {
    readonly project: { readonly name: string };
    readonly repositories: readonly { readonly private: boolean }[];
    readonly investigate: readonly {
      readonly source: string;
      readonly tracker: string;
      readonly agent: boolean;
    }[];
  };
};

/**
 * Lists a project's log sources: the mounts its `[[investigate]]` entries read with an agent that have a logs slot, only when its repository is private, since a public repository's pull request must never show a log line.
 * @param projects The workspace's projects.
 * @param sources The built log sources, by mount id.
 * @returns A lookup by project name; a public project, one with no source, or one not in the workspace has none.
 */
export function projectLogs(
  projects: readonly LoggedProject[],
  sources: ReadonlyMap<string, LogSource>,
): (project: string) => readonly ProjectLog[] {
  return (name) =>
    projects
      .filter((project) => project.file.project.name === name && repositoryPrivate(project))
      .flatMap((project) =>
        project.file.investigate.flatMap((entry) => {
          const logs = entry.agent ? sources.get(entry.source) : undefined;
          return logs === undefined ? [] : [{ source: entry.source, tracker: entry.tracker, logs }];
        }),
      );
}

/** A worker's agent sessions: the port the engine opens them through, and a stop that closes them and the proxy. */
export interface RunningSessions {
  readonly agents: AgentPort;
  readonly registryProxyUrl: string;
  readonly stop: () => Promise<void>;
}

/**
 * Names a repository by the path of its URL, without a trailing .git.
 * @param url The repository's https URL.
 * @returns Its name, such as owner/name.
 */
export function repositoryNameOf(url: string): string {
  return new URL(url).pathname.replace(/^\/+/, '').replace(/\.git$/, '');
}

/** The part of a run's input that names the commit its item was seen on. */
const SeenInput = z.object({ item: z.object({ seenCommit: z.string().regex(/^[0-9a-f]{40}$/) }) });

/** The part of a retry's input that names the checkout of the run it retried, as a retry from the checks carries it, with the commit its last review round saved. */
const SlotInput = z.object({
  slot: z.object({
    path: z.string().min(1),
    saved: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .optional(),
  }),
});

/** The stage of card.to-pr whose retry goes on in the checkout of the run it retried: the checks, whose input's checkout holds every change the run made. The review is entered only by a jump from the checks, so no retry starts there, and a later stage pushed fixes it never saved in the checkout, so a retry from it starts from a fresh one. */
const checksStage = 4;

/**
 * Tells whether a retry goes on in the checkout of the run it retried, which only a card.to-pr retry from its checks does; any other workflow's retry, such as one of pr.review from its own checks, gets a fresh checkout.
 * @param workflow The run's workflow.
 * @param stage The stage the retry starts from.
 * @returns Whether it borrows the checkout.
 */
export function borrowsCheckout(workflow: string, stage: number | null): boolean {
  return workflow === cardWorkflow && stage === checksStage;
}

/**
 * Names the checkout a card.to-pr retry from the checks works in: the run its input's checkout folder is named by, so the retry goes on from the work and the commits there, and the commit its stage saved last, which the checkout is put back at; none when the stage saved none, so the checkout is taken as it is. None at all for a run that is no retry, a retry from another stage, or one whose input names no checkout.
 * @param row The run's workflow and input, the run it retried and the stage it retries from.
 * @param run The run.
 * @returns The run the checkout belongs to and the commit to start from, or undefined for the run's own.
 */
function checkoutRun(
  row:
    | {
        readonly workflow: string;
        readonly input: unknown;
        readonly retry_of: string | null;
        readonly retry_from_stage: number | null;
      }
    | undefined,
  run: RunId,
): { readonly checkout: RunId; readonly resumeAt?: string } | undefined {
  if (row === undefined || row.retry_of === null) return undefined;
  if (!borrowsCheckout(row.workflow, row.retry_from_stage)) return undefined;
  const slot = SlotInput.safeParse(row.input).data?.slot;
  const owner = slot === undefined ? undefined : runIdSchema.safeParse(basename(slot.path)).data;
  if (slot === undefined || owner === undefined || owner === run) return undefined;
  return { checkout: owner, ...(slot.saved === undefined ? {} : { resumeAt: slot.saved }) };
}

/** The base commit a replay's input is pinned to. */
const PinnedInput = z.object({ base: z.string().regex(/^[0-9a-f]{40}$/) });

/**
 * Finds the repository a run works on: the first repository of its project in the workspace, with the project's name, its checks, the timeouts its stages name, the commit the run's item was seen on when it names one, and, for a card.to-pr retry from the checks when the sandbox protects a checkout's history, the run whose checkout it works in; under any other sandbox a retry gets a fresh checkout, since nothing it finds in the old one can be trusted. Its base is the repository's configured branch, or for a replay the commit it is pinned to, so its sessions before the checkout read the tree the replayed run read.
 * @param database The worker's database.
 * @param projects The workspace's projects.
 * @param sandbox What the sandbox sessions and checks run in promises.
 * @returns A lookup by run, with the project's never_edit globs when it lists some, refusing a run whose project the workspace no longer has.
 */
export function repositoryOf(
  database: Database,
  projects: readonly Project[],
  sandbox: SandboxContract | undefined,
): PortDependencies['repositoryOf'] {
  return async (runId) => {
    const found = await transaction(database, async (open) => {
      const row = await open
        .selectFrom('runs')
        .innerJoin('projects', 'projects.id', 'runs.project_id')
        .select([
          'projects.slug',
          'runs.workflow',
          'runs.input',
          'runs.retry_of',
          'runs.retry_from_stage',
        ])
        .where('runs.id', '=', runId)
        .executeTakeFirst();
      return ok(row === undefined ? undefined : { ...row, replay: await replaying(open, runId) });
    });
    if (!found.ok) return found;
    const project = projects.find((entry) => entry.file.project.name === found.value?.slug);
    const first = project?.file.repositories[0];
    if (project === undefined || first === undefined)
      return err(problem(errors, 'error_run_not_found', { run: runId }));
    const repository = { name: repositoryNameOf(first.url), url: first.url };
    const seen = SeenInput.safeParse(found.value?.input).data?.item.seenCommit;
    const owner = sandbox?.protectsCheckoutHistory ? checkoutRun(found.value, runId) : undefined;
    const pinned =
      found.value?.replay === true ? PinnedInput.safeParse(found.value.input) : undefined;
    const base = pinned?.data?.base ?? first.branch;
    const globs = project.file.project.never_edit;
    return ok({
      repository,
      project: project.file.project.name,
      checks: declaredOf(project),
      allowInstalls: project.file.project.allow_installs,
      stages: project.file.stages,
      ...(globs.length === 0 ? {} : { neverEdit: globs }),
      ...(base === undefined ? {} : { base }),
      ...(seen === undefined ? {} : { seenCommit: seen }),
      ...owner,
    });
  };
}

/** The part of a run's frozen settings that says what its sessions may do. */
const StoredMode = z.object({ mode: z.enum(runModes) });

/**
 * Reads the mode a run was started in, and the tools the workspace's modes allow it, which cap what its sessions may do.
 * @param database The worker's database.
 * @param modes The workspace's modes.
 * @returns A lookup by run: `error_run_not_found` for a run that is gone, `error_run_mode_unknown` for a stored mode this release does not know.
 */
export function modeOf(
  database: Database,
  modes: ModeTable,
): (runId: RunId) => Promise<Result<RunAccess, Problem>> {
  return async (runId) => {
    const found = await transaction(database, async (open) =>
      ok(
        await open.selectFrom('runs').select('settings').where('id', '=', runId).executeTakeFirst(),
      ),
    );
    if (!found.ok) return found;
    if (found.value === undefined)
      return err(problem(errors, 'error_run_not_found', { run: runId }));
    const stored = StoredMode.safeParse(found.value.settings);
    return stored.success
      ? ok({ mode: stored.data.mode, allowed: modes[stored.data.mode] })
      : err(problem(errors, 'error_run_mode_unknown', { run: runId }));
  };
}

/**
 * Reads a run's spend so far, which the proxy holds a session's calls under.
 * @param database The worker's database.
 * @returns A lookup by run.
 */
export function spendOf(database: Database): (runId: RunId) => Promise<Result<number, Problem>> {
  return async (runId) => {
    const row = await transaction(database, async (open) =>
      ok(
        await open
          .selectFrom('runs')
          .select('spent_micro_usd')
          .where('id', '=', runId)
          .executeTakeFirst(),
      ),
    );
    if (!row.ok) return row;
    return row.value === undefined
      ? err(problem(errors, 'error_run_not_found', { run: runId }))
      : ok(row.value.spent_micro_usd);
  };
}

/**
 * Reads the models with a price in force; the proxy refuses a call to any other.
 * shortcut: read once when the worker starts, so a new price applies after a restart; reread it per call if prices start changing while workers run.
 * @param database The worker's database.
 * @returns The priced models.
 */
export async function pricedModels(
  database: Database,
): Promise<Result<ReadonlySet<string>, Problem>> {
  const rows = await transaction(database, async (open) =>
    ok(
      await open
        .selectFrom('prices')
        .select('model')
        .distinct()
        .where('effective_at', '<=', new Date())
        .execute(),
    ),
  );
  return rows.ok ? ok(new Set(rows.value.map((row) => row.model))) : rows;
}

/**
 * Gives git the sign-in of the first mounted forge that offers one, for private mirrors, through its credential helper only; the forge asks for its token at each fetch, so it is never stale.
 * shortcut: git signs in to one host; take each forge's host when a workspace mounts two forges that both need it.
 * @param forges The mounted forges, by mount id, in mount order.
 * @returns The git port's options.
 */
export function gitOptions(forges: ReadonlyMap<string, Pick<Forge, 'git'>>): GitPortOptions {
  const git = [...forges.values()].find((forge) => forge.git !== undefined)?.git;
  return git === undefined ? {} : { credentials: git };
}

/**
 * Opens member credentials when EDGAR_SECRET_KEY is set: the key, every stored value, so the proxy redacts them from the start; a value that cannot be decrypted is logged and skipped.
 * @param context The workspace's variables, the database and the logger.
 * @returns The member keys, undefined when the key is not set, or why the key or the values cannot be read.
 */
async function memberKeysOf(
  context: SessionContext,
): Promise<Result<MemberKeys | undefined, Problem>> {
  const text = context.environment['EDGAR_SECRET_KEY'];
  if (text === undefined || text === '') return ok(undefined);
  const key = sealingKey(text);
  if (!key.ok) return key;
  const providers = mountedProviders(context.mounts);
  const values = await credentialSecrets(context.database, key.value, providers, (failure) => {
    context.logger.log('warn', 'credential unreadable', { code: failure.code });
  });
  if (!values.ok) return values;
  return ok({
    database: context.database,
    key: key.value,
    seen: new Set(values.value),
  });
}

/**
 * Lists the shell lines a project declares, which its sessions may run as they are, without the policy or the judge: its checks, then its setup steps.
 * @param project The project.
 * @returns Each line with the folder it runs from.
 */
export function declaredOf(project: Project): readonly DeclaredCheck[] {
  return [...project.file.checks, ...project.file.setup].map(({ run, cwd }) => ({ run, cwd }));
}

/**
 * Starts the registry tunnel on the registries the workspace names.
 * @param workspace The loaded workspace.
 * @param port The loopback port, 0 for a free one.
 * @returns The running tunnel.
 */
function tunnelOf(workspace: Workspace, port: number): ReturnType<typeof startTunnel> {
  return startTunnel(registryTunnelOf(workspace.file.sandbox.registry_hosts), port);
}

/**
 * Lists the bare mirrors of the workspace's repositories, where the slot service keeps them, whether fetched yet or not.
 * @param workspace The workspace.
 * @param mirrorsRoot The mirrors folder.
 * @returns The mirrors.
 */
export function mirrorsOf(workspace: Workspace, mirrorsRoot: string): readonly Mirror[] {
  return workspace.projects.flatMap((project) =>
    project.file.repositories.map((repository) => {
      const name = repositoryNameOf(repository.url);
      return { name, path: join(mirrorsRoot, `${name}.git`), url: repository.url };
    }),
  );
}

/**
 * Builds what the Go module server needs: the toolchain cache, the workspace mirrors whose modules it never asks for, with their declared module paths, the host's commands, a request to the Go proxy that follows no redirect and gives up after a minute, and the logger.
 * @param cacheRoot The toolchain cache.
 * @param logger The logger.
 * @param mirrors The workspace mirrors.
 * @returns The context.
 */
function goModuleContext(
  cacheRoot: string,
  logger: Logger,
  mirrors: readonly Mirror[],
): GoModuleContext {
  return {
    cacheRoot,
    mirrors: freshMirrors(mirrors, { read: hostEffects.read, logger, now: Date.now }),
    read: hostEffects.read,
    upstream: (url) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(60_000) }),
    logger,
  };
}

/**
 * Starts the worker's model proxy: the priced models, member credentials when EDGAR_SECRET_KEY is set, and the workspace keys.
 * @param settings The proxy's port.
 * @param context The workspace's variables, the database, the mounts and the logger.
 * @param send The upstream the proxy sends through.
 * @returns The proxy, or why the prices or the member credentials cannot be read.
 */
async function modelProxyOf(
  settings: SessionSettings,
  context: SessionContext,
  send: (url: string, init: RequestInit) => Promise<Response>,
): Promise<Result<ModelProxy, Problem>> {
  const models = await pricedModels(context.database);
  if (!models.ok) return models;
  const members = await memberKeysOf(context);
  if (!members.ok) return members;
  const providers = mountedProviders(context.mounts);
  return ok(
    startModelProxy({
      ...(members.value === undefined ? {} : { members: members.value }),
      environment: providerEnvironment(context.mounts, context.environment, providers),
      providers,
      spendOf: spendOf(context.database),
      upstream: send,
      priced: (model) => models.value.has(model),
      logger: context.logger,
      serve: (options, port) => {
        const server = startProxy(options, port);
        return { port: server.port ?? port, stop: () => server.stop() };
      },
      port: settings.proxyPort,
      ...(settings.toolchains === undefined
        ? {}
        : {
            modules: goModuleServer(
              goModuleContext(
                settings.toolchains.cacheRoot,
                context.logger,
                mirrorsOf(context.workspace, settings.mirrorsRoot),
              ),
            ),
          }),
    }),
  );
}

/**
 * Lets the agent's user reach a guard socket; the guard folder itself stays closed to everyone else.
 * @param socket The socket's path.
 * @returns Nothing, or why it could not be shared.
 */
function shareSocket(socket: string): Result<void, string> {
  return fromThrowing(() => {
    chmodSync(socket, 0o666);
  }, describeThrown);
}

/**
 * Reads the host's facts and builds what a session unit is made from on it.
 * @param settings The session root, the guard command and the session PATH.
 * @param registryProxyUrl The registry tunnel the units reach package registries through.
 * @param environments The runs' slot environments, whose variables sessions get.
 * @returns The host dependencies, without the proxy.
 */
async function hostOf(
  settings: SessionSettings,
  registryProxyUrl: string,
  environments: RunEnvironments,
): Promise<Omit<HostDependencies, 'proxy'>> {
  return {
    facts: await readHostFacts(),
    sessionRoot: settings.sessionRoot,
    searchPath: settings.searchPath,
    registryProxyUrl,
    goModCache:
      settings.toolchains === undefined ? undefined : goModCache(settings.toolchains.cacheRoot),
    goModuleServer: settings.toolchains !== undefined,
    projectCaches:
      settings.toolchains === undefined ? undefined : projectCaches(settings.toolchains.cacheRoot),
    limits: unitLimits,
    cli: settings.cli,
    effects: hostEffects,
    variables: environments.known,
    resume: environments.resume,
  };
}

/**
 * Checks every project's `[stages]` against the stages card.to-pr lets a project change and the agents the registry loaded.
 * @param projects The workspace's projects.
 * @param agents The names of the loaded agents.
 * @returns Every problem found, none when each project's stages are sound.
 */
export function projectStageProblems(
  projects: readonly {
    readonly file: {
      readonly project: { readonly name: string };
      readonly stages: Parameters<typeof stageProblems>[1];
    };
  }[],
  agents: ReadonlySet<string>,
): Problems {
  return projects.flatMap((project) =>
    stageProblems(project.file.project.name, project.file.stages, agents),
  );
}

/**
 * Checks the `[workflows]` knobs of edgar.toml and of every project file against the workflows that take them.
 * @param workspace The workspace's file and projects.
 * @returns Every problem found, none when each knob is known and in range.
 */
export function workflowKnobProblems(workspace: {
  readonly file: Pick<Workspace['file'], 'workflows'>;
  readonly projects: readonly {
    readonly file: {
      readonly project: { readonly name: string };
      readonly workflows: Project['file']['workflows'];
    };
  }[];
}): Problems {
  return [
    ...knobProblems('edgar.toml', workspace.file.workflows),
    ...workspace.projects.flatMap((project) =>
      knobProblems(`projects/${project.file.project.name}/edgar.toml`, project.file.workflows),
    ),
  ];
}

/**
 * Resolves the modes and loads the agents and the shared skills, then each project's own skills, which may not take a shared skill's name; a project whose `[stages]` turn off a stage every run needs, ask an approval no stage can wait for, or name an agent the registry did not load, a knob no workflow takes, and a tool an agent or a mode names that no mount offers, stop the start.
 * @param workspace The workspace.
 * @param tools The tools the mounts offer.
 * @returns The modes, the registry and the skills by project, or every problem found.
 */
export async function catalogsOf(
  workspace: Workspace,
  tools: readonly MountedTool[],
): Promise<
  Result<
    {
      readonly modes: ModeTable;
      readonly registry: Registry;
      readonly projectSkills: ReadonlyMap<string, SkillCatalog>;
    },
    Problems
  >
> {
  const modes = resolveModes(workspace.file.modes);
  if (!modes.ok) return err([modes.error]);
  const registry = await loadRegistry(workspace.root, { forced: workspace.file.agents.skills });
  if (!registry.ok) return registry;
  const agents = new Set(registry.value.agents.map((agent) => agent.frontmatter.name));
  const found = [
    ...projectStageProblems(workspace.projects, agents),
    ...workflowKnobProblems(workspace),
    ...unofferedTools(registry.value.agents, modes.value, tools),
  ];
  if (found.length > 0) return err(found);
  const projects = workspace.projects.map((project) => ({
    name: project.file.project.name,
    folder: project.folder,
  }));
  const projectSkills = await loadProjectSkills(projects, registry.value.skills);
  if (!projectSkills.ok) return projectSkills;
  return ok({
    modes: modes.value,
    registry: registry.value,
    projectSkills: projectSkills.value,
  });
}

/**
 * Reads the `[agents]` switches a session's prompt and runtime follow.
 * @param agents The workspace file's `[agents]` section.
 * @returns Whether skills are read on demand, and the output cap when one is set.
 */
function agentSettingsOf(
  agents: Workspace['file']['agents'],
): NonNullable<PortDependencies['agents']> {
  return {
    skillsOnDemand: agents.skills_on_demand,
    ...(agents.tool_output_cap === undefined ? {} : { toolOutputCap: agents.tool_output_cap }),
  };
}

/**
 * Starts a worker's agent sessions: the registry, the model proxy, git with the forge token, the slots, the guard and its judge.
 * @param settings Where sessions live and the guard command.
 * @param context The workspace, its variables, the database, the mounts, the logger and the runs' slot environments.
 * @returns The sessions, or why they cannot start.
 */
export async function startSessions(
  settings: SessionSettings,
  context: SessionContext,
): Promise<Result<RunningSessions, Problems>> {
  const { workspace, database, mounts, logger } = context;
  const catalogs = await catalogsOf(workspace, context.tools);
  if (!catalogs.ok) return catalogs;
  const send = (url: string, init: RequestInit) => fetch(url, init);
  const started = await modelProxyOf(settings, context, send);
  if (!started.ok) return err([started.error]);
  const proxy = started.value;
  const tunnel = tunnelOf(workspace, settings.registryTunnelPort);
  const registryProxyUrl = `http://127.0.0.1:${tunnel.port}`;
  const folders = { slots: settings.slotsRoot, mirrors: settings.mirrorsRoot };
  const git = gitPortFor({ ...gitOptions(context.forges), warn: warningsOf(logger) });
  const port = createAgentPort({
    registry: catalogs.value.registry,
    projectSkills: catalogs.value.projectSkills,
    mounts,
    edgar: unconfiguredEdgar,
    slots: slots(folders, git, releaseSlot, hostEffects.sandbox),
    git,
    repositoryOf: repositoryOf(database, workspace.projects, hostEffects.sandbox),
    wait: pause,
    now: Date.now,
    listen: startGuard,
    reviewer: judgedReviewer(proxy, send, proxy.secrets()),
    guardRoot: settings.guardRoot,
    share: shareSocket,
    proxy,
    host: await hostOf(settings, registryProxyUrl, context.environments),
    workspace: { workspace: workspace.file.workspace.name },
    agents: agentSettingsOf(workspace.file.agents),
    runsRoot: settings.runsRoot,
    logger,
    modeOf: modeOf(database, catalogs.value.modes),
    logs: projectLogs(workspace.projects, context.logs),
    tools: context.tools,
    secrets: context.secrets,
  });
  const providers = proxy.providers.map((provider) => provider.id).join(', ');
  logger.log('info', 'sessions ready', { providers });
  return ok({
    agents: port.port,
    registryProxyUrl,
    stop: async () => {
      await port.dispose();
      await proxy.stop();
      tunnel.stop(true);
    },
  });
}
