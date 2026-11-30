import type { ProviderError } from '../errors/provider';
import type { Result } from '../result/value';

/** A service in one environment, by the names the release provider knows them under. */
export interface ReleaseTarget {
  readonly service: string;
  readonly environment: string;
}

/** One fleet of a service, the commit it runs (a full sha, or the short id the deployer recorded) and when that commit was deployed, as an ISO 8601 time. */
export interface FleetRelease {
  readonly fleet: string;
  readonly commit: string;
  readonly deployedAt: string;
}

/** Where a service runs: `placed` on fleets with their commits, `empty` when the provider knows it but nothing runs there, `absent` when the provider does not know it; a provider that cannot tell answers a failure, never `empty`. */
export type ReleasePlacement =
  | { readonly kind: 'placed'; readonly fleets: readonly FleetRelease[] }
  | { readonly kind: 'empty' }
  | { readonly kind: 'absent' };

/** Tells EDGAR which commit runs where, so a card can wait until its fix is live. */
export interface Releases {
  /** What the service runs now in that environment. */
  readonly running: (
    target: ReleaseTarget,
    signal: AbortSignal,
  ) => Promise<Result<ReleasePlacement, ProviderError>>;
}
