import type { ProviderError } from '../errors/provider';
import type { Secret } from '../extension/secret';
import type { Result } from '../result/value';

/** Where a workspace keeps named secrets, such as a token a person saves for an extension: the host's environment unless one mount provides a store. */
export interface SecretStore {
  /** Names the provider for the doctor and for logs, such as `environment` or `google-cloud-secret-manager`. */
  readonly provider: string;
  /** Reads the current value of one secret; a missing secret is a failure of kind not_found, and no failure ever holds the value. */
  readonly read: (name: string, signal: AbortSignal) => Promise<Result<Secret, ProviderError>>;
}
