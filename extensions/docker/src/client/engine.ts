import {
  err,
  fromPromise,
  fromThrowing,
  ok,
  readBounded,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer, dockerFailure, unanswered, type Call } from './mapping';

/** Where the read-only Docker log proxy listens unless the options name another socket. */
export const defaultSocket = '/run/edgar/docker.sock';

/** The most containers one read covers. */
export const maximumContainers = 20;

/** Sends one request to the Docker Engine API; the path starts with a slash. */
export type DockerFetch = (path: string, init: RequestInit) => Promise<Response>;

/** One answer Docker gave: its status, its headers, the bytes read and whether the budget cut them. */
export interface EngineAnswer {
  readonly status: number;
  readonly headers: Headers;
  readonly bytes: Uint8Array;
  readonly cut: boolean;
}

/** A running container as Docker lists it, by id, name and compose service, and the full commit id its image names, if any. */
export interface Container {
  readonly id: string;
  readonly name: string;
  readonly service: string;
  readonly commit?: string;
}

const timeoutMilliseconds = 15_000;

const listBytes = 4_194_304;

const revisionLabel = 'org.opencontainers.image.revision';

const fullCommit = /^[0-9a-f]{40}$/;

const Listed = z
  .array(
    z.object({
      Id: z.string().regex(/^[0-9a-f]{12,64}$/),
      Names: z.array(z.string().max(300)).max(20),
      Labels: z.record(z.string(), z.string()).nullable().optional(),
    }),
  )
  .max(1000);

/**
 * Builds the fetcher that talks HTTP over a unix socket, the only way this extension reaches Docker.
 * @param socket The socket path.
 * @returns The fetcher.
 */
export function unixFetch(socket: string): DockerFetch {
  return (path, init) => fetch(`http://docker${path}`, { ...init, unix: socket });
}

/**
 * Sends one GET to Docker with a timeout and reads its body within a budget; 200 and 404 come back as answers, any other status as a failure.
 * @param fetcher The Docker fetcher.
 * @param call The call's facts.
 * @param path The path and query.
 * @param budget The most body bytes to read.
 * @param signal Cancels the call.
 * @returns The answer, or the classified failure.
 */
export async function get(
  fetcher: DockerFetch,
  call: Call,
  path: string,
  budget: number,
  signal: AbortSignal,
): Promise<Result<EngineAnswer, ProviderError>> {
  const init: RequestInit = {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMilliseconds)]),
  };
  const sent = await fromPromise(
    () => fetcher(path, init),
    (thrown) => thrown,
  );
  if (!sent.ok) return err(unanswered(call, sent.error));
  const { status, headers } = sent.value;
  const read = await readBounded(sent.value.body, budget);
  if (!read.ok) return err(unanswered(call, read.error));
  if (status === 200 || status === 404) return ok({ status, headers, ...read.value });
  const message = new TextDecoder().decode(read.value.bytes.subarray(0, 500));
  return err(dockerFailure(call, status, { status, message }));
}

/**
 * Lists the running containers that match the filter, by exact name or by label, sorted by name.
 * @param fetcher The Docker fetcher.
 * @param socket The socket path, for problems.
 * @param filter The names or the label to match; none lists every running container.
 * @param signal Cancels the call.
 * @returns The containers, or the classified failure.
 */
export async function listContainers(
  fetcher: DockerFetch,
  socket: string,
  filter: { readonly names: readonly string[] } | { readonly label: string } | undefined,
  signal: AbortSignal,
): Promise<Result<readonly Container[], ProviderError>> {
  const call: Call = { operation: 'containers.list', target: undefined, socket };
  const filters =
    filter === undefined
      ? {}
      : 'names' in filter
        ? { name: filter.names }
        : { label: [filter.label] };
  const path = `/containers/json?filters=${encodeURIComponent(JSON.stringify(filters))}`;
  const answer = await get(fetcher, call, path, listBytes, signal);
  if (!answer.ok) return answer;
  if (answer.value.status !== 200)
    return err(dockerFailure(call, answer.value.status, { status: 404 }));
  if (answer.value.cut) return err(badAnswer(call, `the list is over ${listBytes} bytes`));
  const json = fromThrowing(
    (): unknown => JSON.parse(new TextDecoder().decode(answer.value.bytes)),
    () => undefined,
  );
  const parsed = Listed.safeParse(json.ok ? json.value : undefined);
  if (!parsed.success) return err(badAnswer(call, parsed.error.issues));
  const wanted = filter !== undefined && 'names' in filter ? new Set(filter.names) : undefined;
  return ok(
    parsed.data
      .map((listed) => {
        const name = (listed.Names[0] ?? listed.Id).replace(/^\//, '');
        const service = listed.Labels?.['com.docker.compose.service'] ?? name;
        const commit = listed.Labels?.[revisionLabel];
        return {
          id: listed.Id.slice(0, 12),
          name,
          service,
          ...(commit !== undefined && fullCommit.test(commit) ? { commit } : {}),
        };
      })
      .filter((container) => wanted === undefined || wanted.has(container.name))
      .toSorted((left, right) => left.name.localeCompare(right.name)),
  );
}
