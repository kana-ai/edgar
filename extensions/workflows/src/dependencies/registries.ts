import {
  badAnswerError,
  err,
  fromPromise,
  fromThrowing,
  ok,
  problem,
  providerError,
  retryAtOf,
  unansweredError,
  type Fetcher,
  type MappingRow,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';
import { pythonKey } from './python';
import type { Ecosystem, Release } from './versions';

/** What a registry knows of a package: nothing, as for a private package or none at all, or its releases. */
export type Listing =
  | { readonly known: false }
  | { readonly known: true; readonly releases: readonly Release[] };

/** One ecosystem's registry: its name in messages, the provider name its failures carry, the one host every address of it is on, the path there that lists a package's releases, the type it answers in, how its answer reads, and, for a version no listing shows, the path whose answer proves it exists. */
interface Registry {
  readonly title: string;
  readonly provider: string;
  readonly host: string;
  readonly listing: (name: string) => string;
  readonly accept: string;
  readonly read: (body: string) => readonly Release[] | undefined;
  readonly probe?: (name: string, version: string) => Probe;
}

/** The question that proves one exact version exists: the path asked on the registry's host, and how its answer confirms the version, undefined when the answer does not read. */
interface Probe {
  readonly path: string;
  readonly confirms: (body: string) => boolean | undefined;
}

/** A PyPI project's Simple API answer in JSON: every version, and every file with whether it was withdrawn, as false or the reason. */
const PythonProject = z.object({
  versions: z.array(z.string()),
  files: z.array(
    z.object({ filename: z.string(), yanked: z.union([z.boolean(), z.string()]).catch(false) }),
  ),
});

/** An npm package document, abbreviated: every published version by its number. */
const NodePackage = z.object({ versions: z.record(z.string(), z.unknown()) });

/** One line of a crates.io index file: a version and whether it was withdrawn. */
const RustVersion = z.object({ vers: z.string(), yanked: z.boolean() });

/** The Go module proxy's answer about one version. */
const GoVersion = z.object({ Version: z.string() });

/**
 * Parses a JSON body against a schema.
 * @param body The body.
 * @param schema The schema.
 * @returns The value, or undefined when the body does not match.
 */
function parsed<T>(body: string, schema: z.ZodType<T>): T | undefined {
  const json = fromThrowing(
    (): unknown => JSON.parse(body),
    () => undefined,
  );
  if (!json.ok) return undefined;
  const found = schema.safeParse(json.value);
  return found.success ? found.data : undefined;
}

/**
 * Reads the version a PyPI file name carries: the second part of a wheel's or an egg's, the part after the last dash of a source archive's.
 * @param filename The file name.
 * @returns The version, or undefined for a file of another kind.
 */
function fileVersion(filename: string): string | undefined {
  if (/\.(?:whl|egg)$/.test(filename)) return filename.split('-')[1];
  const stem = /^(.+)\.(?:tar\.gz|tar\.bz2|tar\.xz|tar|tgz|zip)$/.exec(filename)?.[1];
  return stem?.slice(stem.lastIndexOf('-') + 1);
}

/**
 * Reads the releases of a PyPI project's Simple API answer: a version is withdrawn when every file of it the answer names is; one with no file whose name reads counts as installable, so a name it cannot read never refuses a release.
 * @param body The body.
 * @returns The releases, or undefined when the body does not match.
 */
function pythonReleases(body: string): readonly Release[] | undefined {
  const project = parsed(body, PythonProject);
  if (project === undefined) return undefined;
  const filed = new Set<string>();
  const installable = new Set<string>();
  for (const file of project.files) {
    const key = pythonKey(fileVersion(file.filename) ?? '');
    if (key === undefined) continue;
    filed.add(key);
    if (file.yanked === false) installable.add(key);
  }
  return project.versions.map((version) => {
    const key = pythonKey(version) ?? version;
    return { version, yanked: filed.has(key) && !installable.has(key) };
  });
}

/**
 * Reads the versions of a crates.io index file, one JSON object a line.
 * @param body The body.
 * @returns The releases, or undefined when a line does not match.
 */
function rustReleases(body: string): readonly Release[] | undefined {
  const lines = body.split('\n').filter((line) => line.trim() !== '');
  const releases: Release[] = [];
  for (const line of lines) {
    const found = parsed(line, RustVersion);
    if (found === undefined) return undefined;
    releases.push({ version: found.vers, yanked: found.yanked });
  }
  return releases;
}

/**
 * Reads the versions of an abbreviated npm package document.
 * @param body The body.
 * @returns The releases, or undefined when the body does not match.
 */
function nodeReleases(body: string): readonly Release[] | undefined {
  const found = parsed(body, NodePackage);
  if (found === undefined) return undefined;
  return Object.keys(found.versions).map((version) => ({ version, yanked: false }));
}

/**
 * Reads the versions of the Go module proxy's list of a module's tagged versions, one a line.
 * @param body The body.
 * @returns The releases.
 */
function goReleases(body: string): readonly Release[] {
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((version) => ({ version, yanked: false }));
}

/**
 * Escapes a Go module path or version for the module proxy: each capital letter as `!` and its small letter.
 * @param text The path or version.
 * @returns The escaped text.
 */
function goEscaped(text: string): string {
  return text.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);
}

/**
 * Builds the question that proves a Go version no list shows exists: the proxy's facts about that one version, since its list is cached and leaves out fresh tags and every pseudo-version.
 * @param name The module path.
 * @param version The version.
 * @returns The question.
 */
function goProbe(name: string, version: string): Probe {
  return {
    path: `/${goEscaped(name)}/@v/${goEscaped(version)}.info`,
    confirms: (body) => {
      const found = parsed(body, GoVersion);
      return found === undefined ? undefined : found.Version === version;
    },
  };
}

/**
 * Names the folder of a crate in the crates.io index: by its length for names of up to three letters, else by its first four letters.
 * @param name The crate's name, in small letters.
 * @returns The path of its index file.
 */
function cratePath(name: string): string {
  if (name.length <= 2) return `${name.length}/${name}`;
  if (name.length === 3) return `3/${name.slice(0, 1)}/${name}`;
  return `${name.slice(0, 2)}/${name.slice(2, 4)}/${name}`;
}

/** Every ecosystem's registry, which the server's guard lets the check reach. */
const registries = {
  python: {
    title: 'PyPI',
    provider: 'pypi',
    host: 'pypi.org',
    listing: (name) => `/simple/${encodeURIComponent(name)}/`,
    accept: 'application/vnd.pypi.simple.v1+json',
    read: pythonReleases,
  },
  node: {
    title: 'the npm registry',
    provider: 'npm',
    host: 'registry.npmjs.org',
    listing: (name) => `/${encodeURIComponent(name)}`,
    accept: 'application/vnd.npm.install-v1+json',
    read: nodeReleases,
  },
  go: {
    title: 'the Go module proxy',
    provider: 'goproxy',
    host: 'proxy.golang.org',
    listing: (name) => `/${goEscaped(name)}/@v/list`,
    accept: 'text/plain',
    read: goReleases,
    probe: goProbe,
  },
  rust: {
    title: 'crates.io',
    provider: 'crates',
    host: 'index.crates.io',
    listing: (name) => `/${cratePath(name.toLowerCase())}`,
    accept: 'application/json',
    read: rustReleases,
  },
} as const satisfies Record<Ecosystem, Registry>;

/** The hosts the check asks, one for each registry, which the server's guard lets through and no other. */
export const dependencyHosts: readonly string[] = Object.values(registries).map(
  (registry) => registry.host,
);

/**
 * Names an ecosystem's registry as messages say it.
 * @param ecosystem The ecosystem.
 * @returns The registry's name.
 */
export function registryTitle(ecosystem: Ecosystem): string {
  return registries[ecosystem].title;
}

/** One call to a registry: the registry, its operation and package, and the address asked. */
interface Call {
  readonly ecosystem: Ecosystem;
  readonly operation: string;
  readonly target: string;
  readonly url: string;
  readonly name: string;
}

type MappedCode = 'error_registry_rate_limited' | 'error_registry_unavailable';

/** How a status reads: absent, as for a package or version the registry does not know, or a failure asking again may change. */
type StatusRow = MappingRow<MappedCode> | 'absent';

/** The one table of a registry's statuses besides 200: absent, or a temporary failure; every other status is unexpected and permanent. */
const statusRows: ReadonlyMap<string, StatusRow> = new Map(
  Object.entries({
    '404': 'absent',
    '410': 'absent',
    '408': {
      code: 'error_registry_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
    '429': { code: 'error_registry_rate_limited', retry: 'temporary', progress: 'refused' },
    '500': { code: 'error_registry_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '502': { code: 'error_registry_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '503': { code: 'error_registry_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '504': {
      code: 'error_registry_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
    '520': { code: 'error_registry_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '521': { code: 'error_registry_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '522': {
      code: 'error_registry_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
    '523': { code: 'error_registry_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '524': {
      code: 'error_registry_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
  } as const satisfies Record<string, StatusRow>),
);

/** The largest answer body read, above the largest package listing a registry serves; a bigger one is a bad answer. */
export const maximumBytes = 67_108_864;

/** How long one registry call may take before it counts as unanswered. */
const callMilliseconds = 30_000;

/**
 * Classifies a registry's answer that was neither a listing nor absent, by its row of the status table.
 * @param call The call.
 * @param response The answer.
 * @param row Its row, undefined for a status the table does not name.
 * @returns The provider error.
 */
function refusedBy(
  call: Call,
  response: Response,
  row: MappingRow<MappedCode> | undefined,
): ProviderError {
  const { provider, title: registry } = registries[call.ecosystem];
  const vendorCode = String(response.status);
  const values = { registry, name: call.name, status: response.status };
  if (row === undefined) {
    const found = problem(errors, 'error_registry_unexpected', values);
    const facts = {
      retry: 'permanent',
      progress: 'bad_answer',
      vendorCode,
      cause: values,
    } as const;
    return providerError(provider, found, call, facts);
  }
  return providerError(provider, problem(errors, row.code, values), call, {
    retry: row.retry,
    progress: row.progress,
    vendorCode,
    cause: values,
    retryAt: retryAtOf(response.headers, Date.now()),
  });
}

/**
 * Builds the failure of a registry call that got no answer, which only reads, so asking again is safe.
 * @param call The call.
 * @param cause What the fetcher threw.
 * @returns The provider error.
 */
function unanswered(call: Call, cause: unknown): ProviderError {
  const { provider, title: registry } = registries[call.ecosystem];
  const values = { registry, name: call.name };
  return unansweredError(provider, call, cause, {
    refused: problem(errors, 'error_registry_fetch_refused', values),
    unavailable: problem(errors, 'error_registry_unavailable', values),
    retry: 'temporary',
  });
}

/**
 * Reads a response body as text, stopping once it passes the size cap.
 * @param response The response.
 * @returns The text, or why it could not be read: lost when the read itself broke off, as on a timeout.
 */
async function boundedText(
  response: Response,
): Promise<Result<string, { readonly lost: boolean; readonly cause: unknown }>> {
  const body = response.body;
  if (body === null) return ok('');
  const chunks: Uint8Array[] = [];
  const read = await fromPromise(
    async () => {
      const reader = body.getReader();
      let size = 0;
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        const chunk: unknown = next.value;
        size += chunk instanceof Uint8Array ? chunk.byteLength : Infinity;
        if (!(chunk instanceof Uint8Array) || size > maximumBytes) {
          await reader.cancel();
          return false;
        }
        chunks.push(chunk);
      }
      return true;
    },
    (thrown) => ({ lost: true, cause: thrown }),
  );
  if (!read.ok) return read;
  if (!read.value) return err({ lost: false, cause: `the body is over ${maximumBytes} bytes` });
  return ok(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Asks a registry once, within the call's own time limit, reading at most the size cap of its answer.
 * @param fetch The server's fetcher for registries.
 * @param call The call.
 * @param signal Stops the call.
 * @returns The body, undefined when the registry knows no such package or version, or the failure.
 */
async function asked(
  fetch: Fetcher,
  call: Call,
  signal: AbortSignal,
): Promise<Result<string | undefined, ProviderError>> {
  const headers = { accept: registries[call.ecosystem].accept };
  const limited = AbortSignal.any([signal, AbortSignal.timeout(callMilliseconds)]);
  const sent = await fromPromise(
    () => fetch(call.url, { signal: limited, headers }),
    (thrown) => thrown,
  );
  if (!sent.ok) return err(unanswered(call, sent.error));
  const response = sent.value;
  const row = statusRows.get(String(response.status));
  if (row === 'absent') return ok(undefined);
  if (response.status !== 200) return err(refusedBy(call, response, row));
  const body = await boundedText(response);
  if (body.ok) return ok(body.value);
  if (body.error.lost) return err(unanswered(call, body.error.cause));
  const { provider, title: registry } = registries[call.ecosystem];
  const found = problem(errors, 'error_registry_too_large', {
    registry,
    name: call.name,
    bytes: maximumBytes,
  });
  return err(badAnswerError(provider, found, call, body.error.cause));
}

/** What a registry says of one exact version: it exists, it is absent, or its answer says nothing of it. */
export type Probed = 'exists' | 'absent' | 'unjudged';

/** Hears a registry's answer that says nothing of a package's releases, so the check judges it not at all. */
export type Unread = (failure: ProviderError) => void;

/** The permanent answers that say nothing of a package's releases: a status the table does not name, such as a CDN's 403 or a redirect, a body that does not read, and one past the size cap; a false refusal is worse than a miss, so none of them judges a package. */
const unjudgedCodes: ReadonlySet<string> = new Set([
  'error_registry_unexpected',
  'error_registry_bad_answer',
  'error_registry_too_large',
]);

/**
 * Tells whether a failure says nothing of a package's releases, and hears it if so.
 * @param failure The failure.
 * @param unread Hears it.
 * @returns True when the package is left unjudged.
 */
function unjudged(failure: ProviderError, unread: Unread): boolean {
  if (!unjudgedCodes.has(failure.code)) return false;
  unread(failure);
  return true;
}

/**
 * Builds the failure of a body that does not match its registry's schema.
 * @param call The call.
 * @returns The bad answer.
 */
function misread(call: Call): ProviderError {
  const { provider, title: registry } = registries[call.ecosystem];
  const found = problem(errors, 'error_registry_bad_answer', { registry, name: call.name });
  return badAnswerError(provider, found, call, 'the body does not match its schema');
}

/**
 * Lists the releases an ecosystem's registry has of a package.
 * @param fetch The server's fetcher for registries.
 * @param ecosystem The ecosystem.
 * @param name The package's name as the registry knows it.
 * @param signal Stops the call.
 * @param unread Hears an answer that says nothing of the releases, which leaves the package unjudged.
 * @returns The listing, unknown for an answer that says nothing of the releases, or the failure: temporary for an outage, permanent for a host the server refused.
 */
export async function listed(
  fetch: Fetcher,
  ecosystem: Ecosystem,
  name: string,
  signal: AbortSignal,
  unread: Unread,
): Promise<Result<Listing, ProviderError>> {
  const registry: Registry = registries[ecosystem];
  const call = {
    ecosystem,
    operation: 'releases',
    target: name,
    url: `https://${registry.host}${registry.listing(name)}`,
    name,
  };
  const body = await asked(fetch, call, signal);
  if (!body.ok) return unjudged(body.error, unread) ? ok({ known: false }) : body;
  if (body.value === undefined) return ok({ known: false });
  const releases = registry.read(body.value);
  if (releases !== undefined) return ok({ known: true, releases });
  unread(misread(call));
  return ok({ known: false });
}

/**
 * Asks whether a registry has one exact version no listing shows, such as a fresh Go tag or a pseudo-version.
 * @param fetch The server's fetcher for registries.
 * @param ecosystem The ecosystem.
 * @param name The package's name.
 * @param version The version.
 * @param signal Stops the call.
 * @param unread Hears an answer that says nothing of the version, which leaves it unjudged.
 * @returns Whether the version exists: absent too for an ecosystem with no question about one version, unjudged when the answer says nothing of it; or the failure.
 */
export async function probed(
  fetch: Fetcher,
  ecosystem: Ecosystem,
  name: string,
  version: string,
  signal: AbortSignal,
  unread: Unread,
): Promise<Result<Probed, ProviderError>> {
  const registry: Registry = registries[ecosystem];
  const probe = registry.probe?.(name, version);
  if (probe === undefined) return ok('absent');
  const url = `https://${registry.host}${probe.path}`;
  const call = { ecosystem, operation: 'version', target: `${name}@${version}`, url, name };
  const body = await asked(fetch, call, signal);
  if (!body.ok) return unjudged(body.error, unread) ? ok('unjudged') : body;
  if (body.value === undefined) return ok('absent');
  const confirmed = probe.confirms(body.value);
  if (confirmed !== undefined) return ok(confirmed ? 'exists' : 'absent');
  unread(misread(call));
  return ok('unjudged');
}
