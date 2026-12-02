import { err, ok, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { badAnswer, type Call } from '../client/mapping';
import type { VantaFeedContext } from './poll';

/** Where a failing resource is: the asset Vanta found the vulnerability in, such as an image or a repository, and the version that fixes it, when Vanta names one. */
export interface Place {
  readonly asset: string;
  readonly fixedVersion?: string;
}

/** The places of failing resources, by resource id. */
export type Places = ReadonlyMap<string, Place>;

/** The most pages of one list read for the places of one poll. */
export const placePages = 5;

const placePageSize = 100;

const Page = z.object({
  results: z.object({
    data: z.array(z.unknown()).max(placePageSize),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().max(1000).nullable() }),
  }),
});

/** One vulnerability, with the fields a place needs; its id is also the id of the resource that fails a test on it. */
const Vulnerability = z.object({
  id: z.string().min(1).max(200),
  targetId: z.string().min(1).max(200),
  fixedVersion: z.string().min(1).max(200).nullish(),
});

/** One asset that has vulnerabilities, with the fields a place needs. */
const Asset = z.object({ id: z.string().min(1).max(200), name: z.string().trim().min(1).max(500) });

/**
 * Reads one of Vanta's lists, page by page, up to the page bound, leaving out an entry that does not parse.
 * @param context The session.
 * @param list The list's operation and path, and what an entry must hold.
 * @param signal Cancels the calls.
 * @returns The entries, or the classified failure.
 */
async function entriesOf<T>(
  context: VantaFeedContext,
  list: { readonly operation: string; readonly path: string; readonly entry: z.ZodType<T> },
  signal: AbortSignal,
): Promise<Result<readonly T[], ProviderError>> {
  const call: Call = { operation: list.operation, target: undefined };
  const entries: T[] = [];
  let cursor: string | null = null;
  for (let read = 0; read < placePages; read += 1) {
    const query = new URLSearchParams({ pageSize: String(placePageSize) });
    if (cursor !== null) query.set('pageCursor', cursor);
    const answer = await context.session.get(call, list.path, query, signal);
    if (!answer.ok) return answer;
    const page = Page.safeParse(answer.value.json);
    if (!page.success) return err(badAnswer(call, page.error.issues));
    const { data, pageInfo } = page.data.results;
    for (const value of data) {
      const parsed = list.entry.safeParse(value);
      if (parsed.success) entries.push(parsed.data);
    }
    if (!pageInfo.hasNextPage || pageInfo.endCursor === null || pageInfo.endCursor === cursor)
      return ok(entries);
    cursor = pageInfo.endCursor;
  }
  return ok(entries);
}

/** The most reads by id, of vulnerabilities and assets together, one poll makes for the resources the lists left without a place. */
export const lookupLimit = 50;

/** Reads the places of resources one by one, remembering each answer for the rest of the poll and stopping at `lookupLimit` reads. */
export type PlaceLookup = (
  ids: readonly string[],
  signal: AbortSignal,
) => Promise<Result<Places, ProviderError>>;

/**
 * Reads one of Vanta's entries by id: one it does not know, or that does not parse, is none; a failure for now is returned.
 * @param context The session.
 * @param call The operation and its path.
 * @param entry What the entry must hold.
 * @param signal Cancels the call.
 * @returns The entry, none, or the temporary failure.
 */
async function entryOf<T>(
  context: VantaFeedContext,
  call: { readonly operation: string; readonly path: string },
  entry: z.ZodType<T>,
  signal: AbortSignal,
): Promise<Result<T | undefined, ProviderError>> {
  const read = await context.session.get(
    { operation: call.operation, target: undefined },
    call.path,
    new URLSearchParams(),
    signal,
  );
  if (!read.ok) return read.error.retry === 'temporary' ? read : ok(undefined);
  return ok(entry.safeParse(read.value.json).data);
}

/**
 * Builds the lookup of one poll: a resource with no place after the lists were read is read by id, its vulnerability then its asset, each id at most once a poll, and never past `lookupLimit` reads, so a large account costs a bounded number of calls.
 * @param context The session.
 * @returns The lookup.
 */
export function placeLookup(context: VantaFeedContext): PlaceLookup {
  const vulnerabilities = new Map<string, z.infer<typeof Vulnerability> | undefined>();
  const assets = new Map<string, string | undefined>();
  let reads = 0;
  const cached = async <T>(
    seen: Map<string, T | undefined>,
    id: string,
    read: () => Promise<Result<T | undefined, ProviderError>>,
  ): Promise<Result<T | undefined, ProviderError>> => {
    if (seen.has(id) || reads >= lookupLimit) return ok(seen.get(id));
    reads += 1;
    const found = await read();
    if (found.ok) seen.set(id, found.value);
    return found;
  };
  return async (ids, signal) => {
    const places = new Map<string, Place>();
    for (const id of ids) {
      const path = `/v1/vulnerabilities/${encodeURIComponent(id)}`;
      const operation = 'vulnerabilities.get';
      const found = await cached(vulnerabilities, id, () =>
        entryOf(context, { operation, path }, Vulnerability, signal),
      );
      if (!found.ok) return found;
      if (found.value === undefined) continue;
      const { targetId, fixedVersion } = found.value;
      const where = `/v1/vulnerable-assets/${encodeURIComponent(targetId)}`;
      const asset = await cached(assets, targetId, async () => {
        const named = await entryOf(
          context,
          { operation: 'assets.get', path: where },
          Asset,
          signal,
        );
        return named.ok ? ok(named.value?.name) : named;
      });
      if (!asset.ok) return asset;
      if (asset.value === undefined) continue;
      const fixed = fixedVersion === null || fixedVersion === undefined ? {} : { fixedVersion };
      places.set(id, { asset: asset.value, ...fixed });
    }
    return ok(places);
  };
}

/**
 * Reads where each resource that is a vulnerability is: Vanta gives such a resource the vulnerability's id, and the vulnerability names its asset. A resource that is no vulnerability has no place.
 * The lists are read up to `placePages` pages each; a resource past that is read by id through `placeLookup`.
 * @param context The session.
 * @param signal Cancels the calls.
 * @returns The places, or the classified failure.
 */
export async function placesOf(
  context: VantaFeedContext,
  signal: AbortSignal,
): Promise<Result<Places, ProviderError>> {
  const found = await entriesOf(
    context,
    { operation: 'vulnerabilities.list', path: '/v1/vulnerabilities', entry: Vulnerability },
    signal,
  );
  if (!found.ok || found.value.length === 0) return found.ok ? ok(new Map()) : found;
  const assets = await entriesOf(
    context,
    { operation: 'assets.list', path: '/v1/vulnerable-assets', entry: Asset },
    signal,
  );
  if (!assets.ok) return assets;
  const names = new Map(assets.value.map((asset) => [asset.id, asset.name]));
  return ok(
    new Map(
      found.value.flatMap(({ id, targetId, fixedVersion }) => {
        const asset = names.get(targetId);
        if (asset === undefined) return [];
        const fixed = fixedVersion === null || fixedVersion === undefined ? {} : { fixedVersion };
        return [[id, { asset, ...fixed }] as const];
      }),
    ),
  );
}
