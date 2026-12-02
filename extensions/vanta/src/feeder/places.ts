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

/**
 * Reads where each resource that is a vulnerability is: Vanta gives such a resource the vulnerability's id, and the vulnerability names its asset. A resource that is no vulnerability has no place.
 * shortcut: reads at most 500 vulnerabilities and 500 assets, so past that a resource may have no place and routes by its name; read them by id when a mount holds more.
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
