import type { Environment, ExtensionMount, Problems, Result } from '@edgar/core';
import type { Check } from '@edgar/doctor';
import type { SessionSettings } from '../configuration';
import type { Logger } from './logger';

/** The engine as the daemon sees it: a health check and a stop. */
export interface DaemonEngine {
  readonly check: () => Check;
  readonly stop: () => Promise<void>;
}

/** Loads the mounted extensions of a workspace; replaced in tests. */
export type LoadMounts = (
  root: string,
  environment: Environment,
) => Promise<Result<readonly ExtensionMount[], Problems>>;

/** Where the engine logs, where a bug in a timer goes, the systemd watchdog each healthy heartbeat pings and the worker it last killed, how mounts load (tests replace it), where agent sessions live, when this worker runs them, how many worker processes the deployment runs, the web console's address, the address pull requests link kept images under, the workspace's time zone, and the clock (tests replace it). */
export interface EngineContext {
  readonly logger: Logger;
  readonly fatal: (thrown: unknown) => void;
  readonly processes?: number;
  readonly load?: LoadMounts;
  readonly sessions?: SessionSettings | undefined;
  readonly web?: string | undefined;
  readonly publicAddress?: string | undefined;
  readonly timeZone?: string | undefined;
  readonly now?: () => Date;
  readonly watchdog?: (() => Promise<void>) | undefined;
  readonly watchdogKilled?: string | undefined;
}
