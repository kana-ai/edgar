import {
  err,
  FetchRefused,
  feedPosition,
  fromPromise,
  ok,
  problem,
  untrusted,
  upstreamId,
  type FeedItem,
  type FeedPosition,
  type Fetcher,
  type MappingRow,
  type PollPage,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from './error';

/** The host of the status page this example reads. */
export const statusHost = 'status.example.com';

const Incidents = z.object({
  incidents: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        name: z.string().max(300),
        body: z.string().max(20_000),
        updated_at: z.iso.datetime(),
        resolved: z.boolean(),
        url: z.url(),
      }),
    )
    .max(100),
});

/** One incident as the status page lists it. */
type Incident = z.infer<typeof Incidents>['incidents'][number];

type Mapped = 'error_status_unavailable' | 'error_status_rejected';

const statusRows: Readonly<Record<string, MappingRow<Mapped>>> = {
  '429': { code: 'error_status_unavailable', retry: 'temporary', progress: 'refused' },
  '500': { code: 'error_status_unavailable', retry: 'temporary', progress: 'bad_answer' },
  '502': { code: 'error_status_unavailable', retry: 'temporary', progress: 'bad_answer' },
  '503': { code: 'error_status_unavailable', retry: 'temporary', progress: 'refused' },
};

const otherStatus: MappingRow<Mapped> = {
  code: 'error_status_rejected',
  retry: 'permanent',
  progress: 'refused',
};

const operation = 'incidents.list';

/**
 * Builds the provider error of one failed read.
 * @param found The problem a person reads.
 * @param row The retry state and how far the request got.
 * @param cause The original failure or response.
 * @returns The provider error.
 */
function failure(
  found: ReturnType<typeof problem>,
  row: Omit<MappingRow<`error_${string}`>, 'code'>,
  cause: unknown,
): ProviderError {
  return {
    ...found,
    retry: row.retry,
    progress: row.progress,
    provider: 'status-page',
    operation,
    vendorCode: undefined,
    target: undefined,
    cause,
  };
}

/**
 * Reads every incident from the status page; the fetcher allows only the declared host.
 * @param fetch The fetcher EDGAR gives the capability.
 * @param path The path of the incidents JSON.
 * @param signal Stops the read.
 * @returns The incidents, or the classified failure.
 */
export async function readIncidents(
  fetch: Fetcher,
  path: string,
  signal: AbortSignal,
): Promise<Result<readonly Incident[], ProviderError>> {
  const sent = await fromPromise(
    () => fetch(`https://${statusHost}${path}`, { method: 'GET', signal }),
    (thrown) =>
      thrown instanceof FetchRefused
        ? failure(
            problem(errors, 'error_status_fetch_refused', { operation }),
            { retry: 'permanent', progress: 'not_sent' },
            thrown,
          )
        : failure(
            problem(errors, 'error_status_unavailable', { operation, status: 'none' }),
            { retry: 'temporary', progress: 'sent_without_answer' },
            thrown,
          ),
  );
  if (!sent.ok) return sent;
  const response = sent.value;
  if (!response.ok) {
    const row = statusRows[String(response.status)] ?? otherStatus;
    return err(
      failure(
        problem(errors, row.code, { operation, status: response.status }),
        row,
        response.status,
      ),
    );
  }
  const body = await fromPromise(
    (): Promise<unknown> => response.json(),
    (thrown) =>
      failure(
        problem(errors, 'error_status_bad_answer', { operation }),
        { retry: 'permanent', progress: 'bad_answer' },
        thrown,
      ),
  );
  if (!body.ok) return body;
  const parsed = Incidents.safeParse(body.value);
  return parsed.success
    ? ok(parsed.data.incidents)
    : err(
        failure(
          problem(errors, 'error_status_bad_answer', { operation }),
          { retry: 'permanent', progress: 'bad_answer' },
          parsed.error,
        ),
      );
}

/**
 * Turns one incident into a work item; its text is untrusted, so it reaches a prompt only fenced.
 * @param incident The incident.
 * @returns The work item.
 */
function toItem(incident: Incident): FeedItem {
  return {
    upstreamId: upstreamId.parse(incident.id),
    version: incident.updated_at,
    author: { id: 'status-page', email: undefined },
    title: untrusted(incident.name),
    body: untrusted(incident.body),
    labels: [],
    url: incident.url,
    state: incident.resolved ? 'closed' : 'open',
  };
}

/**
 * Reads the incidents changed since the saved position, in one page.
 * @param fetch The fetcher EDGAR gives the capability.
 * @param path The path of the incidents JSON.
 * @param position The newest update time already read, or null the first time.
 * @param signal Stops the read.
 * @returns The page, or the classified failure.
 */
export async function pollIncidents(
  fetch: Fetcher,
  path: string,
  position: FeedPosition | null,
  signal: AbortSignal,
): Promise<Result<PollPage, ProviderError>> {
  const read = await readIncidents(fetch, path, signal);
  if (!read.ok) return read;
  const fresh = read.value.filter(
    (incident) => position === null || incident.updated_at > position,
  );
  const newest = fresh.reduce(
    (latest, incident) => (incident.updated_at > latest ? incident.updated_at : latest),
    position ?? '1970-01-01T00:00:00Z',
  );
  return ok({ items: fresh.map(toItem), next: feedPosition.parse(newest), complete: true });
}
