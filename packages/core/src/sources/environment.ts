import type { ProviderError } from '../errors/provider';
import type { RunId } from '../ids/schemas';
import type { Result } from '../result/value';

/** What a run asks its slot environment for: the run's project, the run, its checkout's folder, and the signal that stops the acquire. */
export interface EnvironmentRequest {
  readonly project: string;
  readonly runId: RunId;
  readonly checkout: string;
  readonly signal: AbortSignal;
}

/** A run's environment: the variables its session and check units get, such as loopback URLs of a running stack, and the call that gives it back. */
export interface EnvironmentLease {
  readonly variables: Readonly<Record<string, string>>;
  readonly release: () => Promise<Result<void, ProviderError>>;
}

/** Gives each run a running environment, such as a dev stack, once its checkout is ready; a worker that restarts asks again for the same run, so acquire hands back the run's lease when it holds one. */
export interface SlotEnvironment {
  readonly acquire: (
    request: EnvironmentRequest,
  ) => Promise<Result<EnvironmentLease, ProviderError>>;
}
