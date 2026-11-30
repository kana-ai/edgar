import type { Outcome } from '@edgar/contracts';

/**
 * Reads every page of a paged route, one after another from the first, so a list can show its true count and page in place.
 * shortcut: holds the whole list in memory, fine while lists stay in the hundreds; read pages on demand when a route answers with its count and takes a page number.
 * @param read Reads the page after a cursor, or the first page without one.
 * @returns Every page in order, or the first refusal; a cursor sent twice is a broken route and throws.
 */
export async function everyPage<Page extends { readonly nextCursor: string | null }>(
  read: (cursor: string | undefined) => Promise<Outcome<Page>>,
): Promise<Outcome<readonly [Page, ...Page[]]>> {
  const first = await read(undefined);
  if (!first.ok) return first;
  const pages: [Page, ...Page[]] = [first.value];
  const seen = new Set<string>();
  let cursor = first.value.nextCursor;
  while (cursor !== null) {
    if (seen.has(cursor)) throw new Error('a paged route sent the same cursor twice');
    seen.add(cursor);
    const next = await read(cursor);
    if (!next.ok) return next;
    pages.push(next.value);
    cursor = next.value.nextCursor;
  }
  return { ok: true, value: pages };
}
