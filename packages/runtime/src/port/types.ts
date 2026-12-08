import type {
  AgentName,
  ArtifactId,
  MicroUsd,
  ProviderError,
  Result,
  RunId,
  SessionId,
  StepId,
} from '@edgar/core';
import type { PermissionPolicy } from '../admission/policy';
import type { PromptPrefix } from '../prompt/prefix';

/** The name of a runtime behind the port, which AGENT.md names it by: a mounted extension's, or `edgar`, the built-in one. */
export type RuntimeName = string;

/** How a session may touch its slot: reviewers and bouncers read only. */
export type SlotAccess = 'read-write' | 'read-only';

/** The agent a session runs, as the runtime needs it; the prefix already holds its instructions. */
export interface SessionAgent {
  readonly name: AgentName;
  readonly model: string;
  /** How hard the model reasons, from the agent's AGENT.md; unset keeps the runtime's own default. */
  readonly effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  readonly definitionSha256: string;
}

/** The spend limits of a session in micro-dollars; null means recorded but not capped. */
export interface SessionBudget {
  readonly sessionCapMicroUsd: MicroUsd | null;
  readonly runCapMicroUsd: MicroUsd | null;
}

/** Everything a runtime needs to start a session; there is no field that turns the guard off; `resume` continues the conversation the session id already holds; `project` names the project whose cache the session reads; `neverEdit` the project's never_edit globs, which its unit makes read-only and its guard keeps every read and edit off. */
export interface SessionSpec {
  readonly sessionId: SessionId;
  readonly runId: RunId;
  readonly stepId: StepId;
  readonly parent: SessionId | null;
  readonly agent: SessionAgent;
  readonly access: SlotAccess;
  readonly prefix: PromptPrefix;
  readonly tools: readonly string[];
  readonly policy: PermissionPolicy;
  readonly slot: string | null;
  readonly project?: string;
  readonly neverEdit?: readonly string[];
  /** The most characters of a shell command's output the session keeps in its context; none keeps the runtime's own limit. */
  readonly toolOutputCap?: number;
  readonly guardSocket: string;
  readonly budget: SessionBudget;
  readonly deadline: Date;
  readonly resume: boolean;
}

/** One user turn: the message and the per-turn context that goes after the prefix. */
export interface TurnInput {
  readonly message: string;
  readonly context: string;
}

/** The tokens of one upstream model request, every field filled, cache tokens included. */
export interface Usage {
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly complete: boolean;
}

/** How a turn ended. */
export type TurnOutcome =
  | 'completed'
  | 'budget_stopped'
  | 'cancelled'
  | 'deadline'
  | 'failed'
  | 'output_incomplete'
  | 'lost';

/** Who cleared or refused a tool call. */
export type ClearedBy = 'policy' | 'reviewer' | 'person';

/** The guard's decision on one tool call, journaled for every call; a denial edgard journals carries the guard's reason. */
export interface ToolDecided {
  readonly type: 'tool.decided';
  readonly callId: string;
  readonly decision: 'allow' | 'deny';
  readonly clearedBy: ClearedBy;
  readonly reason?: string;
}

/** A normalized runtime event; a turn yields exactly one `turn.ended`, last. */
export type RuntimeEvent =
  | { readonly type: 'model.text'; readonly text: string }
  | {
      readonly type: 'tool.requested';
      readonly callId: string;
      readonly tool: string;
      readonly inputSha256: string;
      readonly idempotent: boolean;
      readonly summary?: string;
    }
  | ToolDecided
  | {
      readonly type: 'tool.result';
      readonly callId: string;
      readonly status: 'ok' | 'error' | 'outcome_unknown';
      readonly artifact: ArtifactId | null;
      /** A failed call's output, redacted and cut short by `vendorExcerpt`, so a person can see why it failed. */
      readonly excerpt?: string;
    }
  | { readonly type: 'usage'; readonly requestKey: string; readonly usage: Usage }
  | {
      readonly type: 'turn.ended';
      readonly outcome: TurnOutcome;
      readonly failure?: ProviderError;
    };

/** What a runtime can do, read by the engine and the adapters' callers, and the repository guidance files its program reads from its working folder itself, which a session is not given again. */
export interface RuntimeCapabilities {
  readonly resume: boolean;
  readonly preToolHook: boolean;
  readonly osSandboxOnly: boolean;
  /** Whether it offers its agent the tools mounts offer, which the host serves by `toolsCommand`; a session of one that does not starts without them. */
  readonly mountedTools?: boolean;
  readonly guidance?: readonly string[];
}

/** A started session; disposing it kills its process group and revokes its session token. */
export interface SessionHandle extends AsyncDisposable {
  readonly id: SessionId;
  readonly turn: (input: TurnInput, signal: AbortSignal) => AsyncIterable<RuntimeEvent>;
}

/** One runtime behind the port. */
export interface Runtime {
  readonly name: RuntimeName;
  readonly capabilities: RuntimeCapabilities;
  readonly start: (
    spec: SessionSpec,
    signal: AbortSignal,
  ) => Promise<Result<SessionHandle, ProviderError>>;
}
