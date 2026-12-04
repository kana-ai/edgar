import { EdgarAddress } from '@edgar/configuration';
import { defaultSessionPath } from '@edgar/runtime';
import {
  err,
  ok,
  problem,
  type Environment,
  type Problems,
  type Result,
  type RunId,
} from '@edgar/core';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { errors } from './error';

/** An absolute path with no spaces or characters a unit property or shell would read specially. */
const absolutePath = z.string().regex(/^\/[A-Za-z0-9._/-]{1,200}$/, 'use an absolute path');

/** The variables that turn on agent sessions; all of them, or none. */
const sessionVariables = [
  'EDGAR_SESSION_ROOT',
  'EDGAR_SLOTS_ROOT',
  'EDGAR_MIRRORS_ROOT',
  'EDGAR_RUNS_ROOT',
  'EDGAR_GUARD_ROOT',
  'EDGAR_CLI',
] as const;

const Variables = z.object({
  EDGAR_WORKSPACE: z.string().min(1).default('.'),
  EDGAR_HOST: z.union([z.ipv4(), z.ipv6(), z.literal('localhost')]).default('127.0.0.1'),
  EDGAR_PORT: z.coerce.number().int().min(1).max(65_535).optional(),
  EDGAR_SOCKET: z
    .string()
    .regex(/^\/[A-Za-z0-9._/-]{1,99}$/, 'use an absolute path of at most 100 characters')
    .optional(),
  EDGAR_SESSION_ROOT: absolutePath.optional(),
  EDGAR_SLOTS_ROOT: absolutePath.optional(),
  EDGAR_MIRRORS_ROOT: absolutePath.optional(),
  EDGAR_RUNS_ROOT: absolutePath.optional(),
  EDGAR_GUARD_ROOT: absolutePath.optional(),
  EDGAR_CLI: z
    .string()
    .regex(
      /^\/[A-Za-z0-9._/-]+( \/[A-Za-z0-9._/-]+)*$/,
      'use absolute paths separated by one space',
    )
    .optional(),
  EDGAR_CACHE_ROOT: absolutePath.optional(),
  EDGAR_PROXY_PORT: z.coerce.number().int().min(0).max(65_535).default(0),
  EDGAR_REGISTRY_TUNNEL_PORT: z.coerce.number().int().min(0).max(65_535).default(0),
  EDGAR_SESSION_PATH: z
    .string()
    .regex(
      /^\/[A-Za-z0-9._/-]+(:\/[A-Za-z0-9._/-]+)*$/,
      'use absolute folders separated by a colon',
    )
    .default(defaultSessionPath),
  EDGAR_RELEASE: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
    .default('development'),
  EDGAR_WEB_URL: EdgarAddress.transform((address) => address.replace(/\/+$/, '')).optional(),
  EDGAR_PUBLIC_URL: EdgarAddress.transform((address) => address.replace(/\/+$/, '')).optional(),
  EDGAR_TIME_ZONE: z
    .string()
    .refine(
      (zone) => zone === 'UTC' || Intl.supportedValuesOf('timeZone').includes(zone),
      'use an IANA time zone, such as Europe/Paris',
    )
    .default('UTC'),
  EDGAR_WATCHDOG_KILLED: z
    .string()
    .regex(/^[0-9a-f]{32}$/, "use the 32-character invocation id systemd gives a unit's run")
    .optional(),
});

/** Where Edgar keeps the tools and modules it installs for projects. */
export interface Toolchains {
  readonly cacheRoot: string;
}

/** Where a worker's agent sessions live, the command its guard runs, the model proxy's and the registry tunnel's ports, the only PATH sessions see, where the runtime binaries are found, and the toolchain cache when there is one. */
export interface SessionSettings {
  readonly sessionRoot: string;
  readonly slotsRoot: string;
  readonly mirrorsRoot: string;
  readonly runsRoot: string;
  readonly guardRoot: string;
  readonly cli: readonly string[];
  readonly proxyPort: number;
  readonly registryTunnelPort: number;
  readonly searchPath: string;
  readonly toolchains?: Toolchains;
}

/** edgard's settings, parsed once at start. */
export interface Configuration {
  readonly root: string;
  readonly hostname: string;
  readonly port: number | undefined;
  readonly release: string;
  readonly socket: string | undefined;
  readonly sessions: SessionSettings | undefined;
  readonly web: string | undefined;
  readonly publicAddress: string | undefined;
  /** The workspace's IANA time zone, which reminders' quiet hours and each person's daily summary follow; UTC unless EDGAR_TIME_ZONE sets one. */
  readonly timeZone: string;
  /** The systemd invocation id of the worker the watchdog last killed, which the unit writes for the next start. */
  readonly watchdogKilled: string | undefined;
}

/**
 * Links a run to its page in the web console.
 * @param web The web console's address with no trailing slash, when it is set.
 * @param run The run.
 * @returns The run's page, or undefined when the console's address is unset.
 */
export function runPage(web: string | undefined, run: RunId): string | undefined {
  return web === undefined ? undefined : `${web}/runs/${run}`;
}

/**
 * Finds the edgar binary beside a compiled edgard, the guard command of a built release.
 * @param moduleUrl This module's URL, under /$bunfs/ inside a compiled binary.
 * @param executable The running executable's path.
 * @returns The edgar binary in the same folder, or undefined when edgard runs from source.
 */
export function releaseCli(moduleUrl: string, executable: string): string | undefined {
  return moduleUrl.startsWith('file:///$bunfs/') ? join(dirname(executable), 'edgar') : undefined;
}

/**
 * Reads the session settings: none when no session variable is set, and a problem per missing one when only some are.
 * @param data The parsed variables.
 * @param defaultCli The guard command when EDGAR_CLI is unset.
 * @returns The settings, undefined, or the missing variables.
 */
function sessionsOf(
  data: z.output<typeof Variables>,
  defaultCli: readonly string[] | undefined,
): Result<SessionSettings | undefined, Problems> {
  const given = sessionVariables.filter((name) => data[name] !== undefined);
  if (given.length === 0) return ok(undefined);
  const { EDGAR_SESSION_ROOT, EDGAR_SLOTS_ROOT, EDGAR_MIRRORS_ROOT } = data;
  const { EDGAR_RUNS_ROOT, EDGAR_GUARD_ROOT } = data;
  const cli = data.EDGAR_CLI === undefined ? defaultCli : data.EDGAR_CLI.split(' ');
  const missing = sessionVariables.filter(
    (name) => data[name] === undefined && (name !== 'EDGAR_CLI' || cli === undefined),
  );
  if (
    EDGAR_SESSION_ROOT === undefined ||
    EDGAR_SLOTS_ROOT === undefined ||
    EDGAR_MIRRORS_ROOT === undefined ||
    EDGAR_RUNS_ROOT === undefined ||
    EDGAR_GUARD_ROOT === undefined ||
    cli === undefined
  )
    return err(
      missing.map((variable) =>
        problem(errors, 'error_configuration_invalid', {
          variable,
          reason: 'set every session variable, or none of them',
        }),
      ),
    );
  const shared = sandboxedRoot(EDGAR_RUNS_ROOT, [
    EDGAR_SLOTS_ROOT,
    EDGAR_SESSION_ROOT,
    data.EDGAR_CACHE_ROOT,
  ]);
  if (!shared.ok) return shared;
  return ok({
    sessionRoot: EDGAR_SESSION_ROOT,
    slotsRoot: EDGAR_SLOTS_ROOT,
    mirrorsRoot: EDGAR_MIRRORS_ROOT,
    runsRoot: EDGAR_RUNS_ROOT,
    guardRoot: EDGAR_GUARD_ROOT,
    cli,
    proxyPort: data.EDGAR_PROXY_PORT,
    registryTunnelPort: data.EDGAR_REGISTRY_TUNNEL_PORT,
    searchPath: data.EDGAR_SESSION_PATH,
    ...(data.EDGAR_CACHE_ROOT === undefined
      ? {}
      : { toolchains: { cacheRoot: data.EDGAR_CACHE_ROOT } }),
  });
}

/**
 * Refuses a runs folder that holds a folder sessions write to or lies inside one, since the saved review rounds live in it.
 * @param runs The runs folder.
 * @param roots The folders sessions write to, each when set.
 * @returns Nothing, or the refusal.
 */
function sandboxedRoot(
  runs: string,
  roots: readonly (string | undefined)[],
): Result<undefined, Problems> {
  const inside = (folder: string, other: string): boolean => {
    const away = relative(other, folder);
    return away === '' || (!away.startsWith('..') && !isAbsolute(away));
  };
  const shared = roots.find(
    (root) => root !== undefined && (inside(runs, root) || inside(root, runs)),
  );
  if (shared === undefined) return ok(undefined);
  const reason = `it must lie outside ${shared}, which sessions write to, since the saved review rounds live in it`;
  return err([
    problem(errors, 'error_configuration_invalid', { variable: 'EDGAR_RUNS_ROOT', reason }),
  ]);
}

/**
 * Parses edgard's variables at the boundary.
 * @param environment The process's variables.
 * @param defaultCli The guard command when EDGAR_CLI is unset: the edgar binary beside a compiled edgard.
 * @returns The frozen settings, or one problem per bad variable.
 */
export function parseConfiguration(
  environment: Environment,
  defaultCli: string | undefined = releaseCli(import.meta.url, process.execPath),
): Result<Configuration, Problems> {
  const parsed = Variables.safeParse(environment);
  if (!parsed.success) {
    return err(
      parsed.error.issues.map((issue) =>
        problem(errors, 'error_configuration_invalid', {
          variable: String(issue.path[0] ?? 'environment'),
          reason: issue.message,
        }),
      ),
    );
  }
  const sessions = sessionsOf(parsed.data, defaultCli === undefined ? undefined : [defaultCli]);
  if (!sessions.ok) return sessions;
  return ok(
    Object.freeze({
      root: resolve(parsed.data.EDGAR_WORKSPACE),
      hostname: parsed.data.EDGAR_HOST,
      port: parsed.data.EDGAR_PORT,
      release: parsed.data.EDGAR_RELEASE,
      socket: parsed.data.EDGAR_SOCKET,
      sessions: sessions.value,
      web: parsed.data.EDGAR_WEB_URL,
      publicAddress: parsed.data.EDGAR_PUBLIC_URL,
      timeZone: parsed.data.EDGAR_TIME_ZONE,
      watchdogKilled: parsed.data.EDGAR_WATCHDOG_KILLED,
    }),
  );
}
