import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';
import type { SessionProcesses } from './process';
import type { ModelProvider } from './provider';
import type { Runtime, RuntimeCapabilities, RuntimeName, SessionSpec } from './types';

/** A session process with its stdin and stdout as streams; `kill` stops the session's whole unit. */
export interface SessionPipe {
  readonly stdin: WritableStream<Uint8Array>;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  readonly kill: () => Promise<void>;
}

/** What edgard gives a runtime: the processes of a session, a piped process in the session's unit for runtimes that talk over stdin, the guard hook command and the tool server command for a socket, a binary's version, and the model proxy's base URL for a model provider; the proxy reads the session token from the auth header, so no URL or argv ever holds it. */
export interface RuntimeHost {
  readonly processes: (spec: SessionSpec) => SessionProcesses;
  readonly spawn: (spec: SessionSpec, command: readonly string[]) => Result<SessionPipe, Problem>;
  readonly guardCommand: (socket: string) => readonly string[];
  readonly toolsCommand: (socket: string) => readonly string[];
  readonly binaryVersion: (binary: string) => Promise<Result<string, Problem>>;
  readonly proxyBaseUrl: (provider: ModelProvider) => string;
}

/** A runtime an extension provides: its name, capabilities and program, and how it is built on a host. */
export interface RuntimeAdapter {
  readonly name: RuntimeName;
  readonly capabilities: RuntimeCapabilities;
  /** The program the runtime runs from the session PATH, which `edgar doctor` probes, when it runs one. */
  readonly binary?: string;
  /** The oldest version of that program the runtime supports, which `edgar doctor` compares, when it states one. */
  readonly minimumVersion?: string;
  /** The model providers the runtime's sessions call through the proxy; none for a runtime that calls no model through it. */
  readonly providers?: readonly ModelProvider[];
  /** Fixed variables its sessions get, such as where its program keeps its own state; EDGAR's own session variables always win. */
  readonly environment?: Readonly<Record<string, string>>;
  readonly create: (host: RuntimeHost) => Result<Runtime, Problem>;
}

const defined = new WeakMap<object, RuntimeAdapter>();

/**
 * Defines a runtime: the adapter is copied and frozen, and only this copy is accepted back by `runtimeOf`.
 * @param adapter The runtime's name, capabilities and builder.
 * @returns The frozen copy.
 */
export function defineRuntime(adapter: RuntimeAdapter): RuntimeAdapter {
  const copy: RuntimeAdapter = Object.freeze({
    name: adapter.name,
    capabilities: Object.freeze({ ...adapter.capabilities }),
    ...(adapter.binary === undefined ? {} : { binary: adapter.binary }),
    ...(adapter.minimumVersion === undefined ? {} : { minimumVersion: adapter.minimumVersion }),
    providers: Object.freeze([...(adapter.providers ?? [])]),
    environment: Object.freeze({ ...adapter.environment }),
    create: adapter.create,
  });
  defined.set(copy, copy);
  return copy;
}

/**
 * Reads a runtime back from an extension's opaque runtime slot.
 * @param slot What the extension put in its runtime slot.
 * @returns The adapter, or `error_runtime_not_defined` for anything `defineRuntime` did not return.
 */
export function runtimeOf(slot: object | undefined): Result<RuntimeAdapter, Problem> {
  const adapter = slot === undefined ? undefined : defined.get(slot);
  return adapter === undefined ? err(problem(errors, 'error_runtime_not_defined')) : ok(adapter);
}

/**
 * Lists the model providers of the mounted runtimes, one per id, in mount order.
 * @param mounts The mounted extensions.
 * @returns The providers.
 */
export function mountedProviders(
  mounts: readonly { readonly runtime?: object | undefined }[],
): readonly ModelProvider[] {
  const found = new Map<string, ModelProvider>();
  for (const mount of mounts) {
    const adapter = runtimeOf(mount.runtime);
    const providers = adapter.ok ? (adapter.value.providers ?? []) : [];
    for (const provider of providers) if (!found.has(provider.id)) found.set(provider.id, provider);
  }
  return [...found.values()];
}
