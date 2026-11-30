import type {
  MicroUsd,
  Problem,
  ProviderError,
  Result,
  RunId,
  SessionId,
  StepId,
} from '@edgar/core';
import type { DatabaseFailure } from '@edgar/database';
import type { Redact, RuntimeName, SessionHandle, Usage } from '@edgar/runtime';

/** What an agent step asks the host to open: one runtime session of an agent, its run's remaining budget as the hard cap; `step` is the step's name, which the project's `[stages]` may give a timeout; `timeoutMinutes` is that timeout as the run's settings kept it, absent for a run that kept none, so the host reads the project file; `resume` continues the session a crash, a budget stop or a retry left open. */
export interface AgentRequest {
  readonly runId: RunId;
  readonly stepId: StepId;
  readonly step: string;
  readonly sessionId: SessionId;
  readonly agent: string;
  readonly timeoutMinutes?: number;
  readonly capMicroUsd: MicroUsd;
  readonly deadline: Date;
  readonly resume: boolean;
  readonly record: (
    requestKey: string,
    usage: Usage,
  ) => Promise<Result<{ readonly spent: MicroUsd }, Problem | DatabaseFailure>>;
}

/** The model that answered a session, and whether it is the agent's fallback model. */
export interface Answered {
  readonly model: string;
  readonly fallback: boolean;
}

/** An opened session, what its row pins, where its transcript goes, and the model that answered it so far. */
export interface OpenedSession {
  readonly runtime: RuntimeName;
  readonly resumes: boolean;
  readonly model: string;
  readonly prefixSha256: string;
  readonly definitionSha256: string;
  readonly handle: SessionHandle;
  readonly runFolder: string;
  readonly redact: Redact;
  readonly answered: () => Answered;
}

/** How the engine reaches the runtimes: the host builds the session spec, guard, slot and proxy token of each request. */
export interface AgentPort {
  readonly open: (
    request: AgentRequest,
    signal: AbortSignal,
  ) => Promise<Result<OpenedSession, ProviderError>>;
}
