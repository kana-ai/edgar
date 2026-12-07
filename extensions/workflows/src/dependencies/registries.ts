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
import type { Ecosystem, Release } from './versions';

/** What a registry knows of a package: nothing, as for a private package or none at all, or its releases. */
export type Listing =
  | { readonly known: false }
  | { readonly known: true; readonly releases: readonly Release[] };

/** One ecosystem's registry: its name in messages, the provider name its failures carry, the address that lists a package's releases, the type it answers in, how its answer reads, and, for a version no listing shows, the address whose answer proves it exists. */
interface Registry {
  readonly title: string;
  readonly provider: string;
  readonly listing: (name: string) => string;
  readonly accept: string;
  readonly read: (body: string) => readonly Release[] | undefined;
  readonly probe?: (name: string, version: string) => Probe | undefined;
}

/** The question that proves one exact version exists: the address asked, and how its answer confirms the version. */
interface Probe {
  readonly url: string;
  readonly confirms: (body: string) => boolean;
}

/** A PyPI project's JSON: each release with its files; a release with no file left, or only withdrawn ones, cannot be installed. */
const PythonProject = z.object({
  releases: z.record(z.string(), z.array(z.object({ yanked: z.boolean().catch(false) }))),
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
 * Reads the releases of a PyPI project's JSON.
 * @param body The body.
 * @returns The releases, or undefined when the body does not match.
 */
function pythonReleases(body: string): readonly Release[] | undefined {
  const project = parsed(body, PythonProject);
  if (project === undefined) return undefined;
  return Object.entries(project.releases).map(([version, files]) => ({
    version,
    yanked: files.every((file) => file.yanked),
  }));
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

/** A Go pseudo-version, which names a commit and is never in a module's list of tagged versions. */
const pseudoVersion = /[-.]\d{14}-[0-9a-f]{12}(?:\+incompatible)?$/;

/**
 * Builds the question that proves a Go pseudo-version exists: the proxy's facts about that one commit; a tagged version needs none, since the list shows it.
 * @param name The module path.
 * @param version The version.
 * @returns The question, or undefined for a tagged version.
 */
function goProbe(name: string, version: string): Probe | undefined {
  if (!pseudoVersion.test(version)) return undefined;
  return {
    url: `https://proxy.golang.org/${goEscaped(name)}/@v/${goEscaped(version)}.info`,
    confirms: (body) => parsed(body, GoVersion)?.Version === version,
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
    listing: (name) => `https://pypi.org/pypi/${encodeURIComponent(name)}/json`,
    accept: 'application/json',
    read: pythonReleases,
  },
  node: {
    title: 'the npm registry',
    provider: 'npm',
    listing: (name) => `https://registry.npmjs.org/${encodeURIComponent(name)}`,
    accept: 'application/vnd.npm.install-v1+json',
    read: nodeReleases,
  },
  go: {
    title: 'the Go module proxy',
    provider: 'goproxy',
    listing: (name) => `https://proxy.golang.org/${goEscaped(name)}/@v/list`,
    accept: 'text/plain',
    read: goReleases,
    probe: goProbe,
  },
  rust: {
    title: 'crates.io',
    provider: 'crates',
    listing: (name) => `https://index.crates.io/${cratePath(name.toLowerCase())}`,
    accept: 'application/json',
    read: rustReleases,
  },
} as const satisfies Record<Ecosystem, Registry>;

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

/** The answers a registry gives that asking again may change; every other status but 200, 404 and 410 is unexpected and permanent. */
const statusRows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    '429': { code: 'error_registry_rate_limited', retry: 'temporary', progress: 'refused' },
    '500': { code: 'error_registry_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '502': { code: 'error_registry_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '503': { code: 'error_registry_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '504': {
      code: 'error_registry_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
  } as const satisfies Record<string, MappingRow<MappedCode>>),
);

/** The statuses by which a registry says it knows no such package or version. */
const absent: ReadonlySet<number> = new Set([404, 410]);

/** How long one registry call may take before it counts as unanswered. */
const callMilliseconds = 30_000;

/**
 * Classifies a registry's answer that was neither a listing nor absent, by the status table.
 * @param call The call.
 * @param response The answer.
 * @returns The provider error.
 */
function refusedBy(call: Call, response: Response): ProviderError {
  const { provider, title: registry } = registries[call.ecosystem];
  const row = statusRows.get(String(response.status));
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
 * Asks a registry once, within the call's own time limit.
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
  if (absent.has(response.status)) return ok(undefined);
  if (response.status !== 200) return err(refusedBy(call, response));
  const body = await fromPromise(
    () => response.text(),
    (thrown) => thrown,
  );
  return body.ok ? ok(body.value) : err(unanswered(call, body.error));
}

/**
 * Lists the releases an ecosystem's registry has of a package.
 * @param fetch The server's fetcher for registries.
 * @param ecosystem The ecosystem.
 * @param name The package's name as the registry knows it.
 * @param signal Stops the call.
 * @returns The listing, or the failure.
 */
export async function listed(
  fetch: Fetcher,
  ecosystem: Ecosystem,
  name: string,
  signal: AbortSignal,
): Promise<Result<Listing, ProviderError>> {
  const registry: Registry = registries[ecosystem];
  const call = {
    ecosystem,
    operation: 'releases',
    target: name,
    url: registry.listing(name),
    name,
  };
  const body = await asked(fetch, call, signal);
  if (!body.ok) return body;
  if (body.value === undefined) return ok({ known: false });
  const releases = registry.read(body.value);
  if (releases !== undefined) return ok({ known: true, releases });
  const found = problem(errors, 'error_registry_bad_answer', { registry: registry.title, name });
  return err(badAnswerError(registry.provider, found, call, 'the body does not match its schema'));
}

/**
 * Asks whether a registry has one exact version no listing shows, such as a Go pseudo-version.
 * @param fetch The server's fetcher for registries.
 * @param ecosystem The ecosystem.
 * @param name The package's name.
 * @param version The version.
 * @param signal Stops the call.
 * @returns True or false, undefined when the registry has no such question, or the failure.
 */
export async function probed(
  fetch: Fetcher,
  ecosystem: Ecosystem,
  name: string,
  version: string,
  signal: AbortSignal,
): Promise<Result<boolean | undefined, ProviderError>> {
  const registry: Registry = registries[ecosystem];
  const probe = registry.probe?.(name, version);
  if (probe === undefined) return ok(undefined);
  const { url } = probe;
  const call = { ecosystem, operation: 'version', target: `${name}@${version}`, url, name };
  const body = await asked(fetch, call, signal);
  if (!body.ok) return body;
  return ok(body.value !== undefined && probe.confirms(body.value));
}
