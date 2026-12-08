import type { AgentDefinition, Registry, RunMode, SkillCatalog, ToolName } from '@edgar/agents';
import type {
  ExtensionMount,
  MountedTool,
  Problem,
  ProviderError,
  Result,
  RunId,
} from '@edgar/core';
import type { AgentRequest } from '@edgar/engine';
import type {
  Asker,
  DeclaredCheck,
  GitPort,
  Repository,
  Runtime,
  RuntimeAdapter,
  RuntimeName,
  SessionHandle,
  Slots,
  Wait,
} from '@edgar/runtime';
import type { Guidance, Section } from './guidance';
import type { ProjectLog } from './logs';
import type { Logger } from '../process/logger';
import type { Listen } from './guard';
import type { HostDependencies } from './host';
import type { ModelProxy } from './proxy';

/** The timeout each stage of a project names, by agent step. */
export type Stages = Readonly<Record<string, { readonly timeout_minutes: number }>>;

/** What the agent port is built from; every outside effect is injected, the clock the turns are watched on included. `projectSkills` holds each project's own skills, which every agent of that project's runs reads; none when absent. `logs` gives a project's log sources by its name. */
export interface PortDependencies {
  readonly registry: Registry;
  readonly projectSkills?: ReadonlyMap<string, SkillCatalog>;
  readonly mounts: readonly ExtensionMount[];
  readonly edgar: RuntimeAdapter;
  readonly slots: Pick<Slots, 'create' | 'check' | 'remove'>;
  readonly git: Pick<GitPort, 'run'>;
  readonly repositoryOf: (runId: RunId) => Promise<
    Result<
      {
        readonly repository: Repository;
        readonly base?: string;
        readonly project: string;
        readonly checks: readonly DeclaredCheck[];
        readonly allowInstalls?: boolean;
        readonly stages: Stages;
        readonly seenCommit?: string;
        readonly neverEdit?: readonly string[];
        /** The run whose checkout a retry from the checks works in; none for the run's own. */
        readonly checkout?: RunId;
        /** The commit a retry's checkout is put back at, the one its stage saved last; none when it saved none, so the checkout is taken as it is. */
        readonly resumeAt?: string;
      },
      Problem
    >
  >;
  readonly wait: Wait;
  readonly now: () => number;
  readonly listen: Listen;
  readonly reviewer: ReviewerFactory | undefined;
  readonly guardRoot: string;
  readonly share: (socket: string) => Result<void, string>;
  readonly proxy: Omit<ModelProxy, 'stop'>;
  readonly host: Omit<HostDependencies, 'proxy'>;
  readonly workspace: Readonly<Record<string, string>>;
  /** The workspace's `[agents]` switches; none keeps skills read up front and the runtime's own output limit. */
  readonly agents?: { readonly skillsOnDemand: boolean; readonly toolOutputCap?: number };
  readonly runsRoot: string;
  readonly logger: Logger;
  readonly modeOf: (runId: RunId) => Promise<Result<RunAccess, Problem>>;
  readonly logs: (project: string) => readonly ProjectLog[];
  readonly tools: readonly MountedTool[];
  /** The workspace's secret values of at least eight characters, which no tool call may carry out or answer. */
  readonly secrets: readonly string[];
}

/** One session's reviewer of guard asks, and its dispose, which ends what it holds such as its own proxy token. */
interface SessionReviewer {
  readonly ask: Asker;
  readonly dispose: () => Promise<void>;
}

/** Builds the reviewer of one session from its request. */
export type ReviewerFactory = (
  request: AgentRequest,
  commands: readonly DeclaredCheck[],
) => SessionReviewer;

/** The port's own state: each runtime built once, and the sessions still open. */
export interface PortState {
  readonly runtimes: Map<RuntimeName, Runtime>;
  readonly live: Set<SessionHandle>;
}

/** What a session is opened from once its agent, runtime, slot and project are known; `pinned` is the commit of a pinned checkout, undefined on the run checkout, and `neverEdit` the project's globs no session reads or writes. */
export interface Prepared {
  readonly request: AgentRequest;
  readonly definition: AgentDefinition;
  readonly runtime: Runtime;
  readonly slot: string;
  readonly project: string;
  readonly checks: readonly DeclaredCheck[];
  readonly allowInstalls: boolean;
  readonly timeoutMinutes: number;
  readonly neverEdit: readonly string[];
  readonly tools: readonly ToolName[];
  readonly guidance: readonly Guidance[];
  readonly logs: Section;
  readonly pinned: string | undefined;
}

/**
 * Turns a problem found before any session started into the port's failure.
 * @param cause The problem.
 * @param operation The step of opening that failed.
 * @param target What it failed on.
 * @returns The permanent, unsent failure.
 */
export function refused(cause: Problem, operation: string, target: string): ProviderError {
  return {
    ...cause,
    retry: 'permanent',
    progress: 'not_sent',
    provider: 'edgard',
    operation,
    vendorCode: undefined,
    target,
    cause: undefined,
  };
}

/** A run's mode and the tools the workspace's modes allow it. */
export interface RunAccess {
  readonly mode: RunMode;
  readonly allowed: readonly ToolName[];
}
