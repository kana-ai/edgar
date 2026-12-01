import { ScreenDocument, type Client, type Refusal } from '@edgar/contracts';

/** What an extension screen shows, or the refusal that takes its place. */
export type ScreenLoad =
  | { readonly kind: 'refused'; readonly refusal: Refusal }
  | { readonly kind: 'loaded'; readonly document: ScreenDocument };

/** A mount id or screen id as an extension may name it: a lowercase slug. */
const slug = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** The refusal for an address no extension screen answers. */
const missing: Refusal = {
  code: 'not_found',
  message: 'No extension screen answers this address.',
  fix: 'Open the screen from the sidebar.',
};

/** The refusal for a screen the app cannot draw: the extension answered outside the screen document. */
const undrawable: Refusal = {
  code: 'unavailable',
  message: 'The extension answered a screen this app cannot draw.',
  fix: 'Update the extension; this is a bug in it.',
};

/**
 * Reads the query an extension screen gets: the first value of each name.
 * @param query The query as Next hands it over.
 * @returns One string per name.
 */
export function screenQueryOf(
  query: Readonly<Record<string, string | readonly string[] | undefined>>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(query).flatMap(([name, value]) => {
      const first = typeof value === 'string' ? value : value?.[0];
      return first === undefined ? [] : [[name, first]];
    }),
  );
}

/**
 * Reads one extension screen: the mount's GET route at `/<screen id>` with the page's query, parsed as a screen document.
 * @param client The client for this request.
 * @param mountId The mount in the address.
 * @param screenId The screen in the address.
 * @param query The page's query.
 * @returns The document, or the refusal: not found for an address that names no screen, unavailable for a document the app cannot draw.
 */
export async function loadScreen(
  client: Client,
  mountId: string,
  screenId: string,
  query: Readonly<Record<string, string>>,
): Promise<ScreenLoad> {
  if (!slug.test(mountId) || !slug.test(screenId)) return { kind: 'refused', refusal: missing };
  const answer = await client.extension('GET', mountId, `/${screenId}`, query);
  if (!answer.ok) return { kind: 'refused', refusal: answer.error };
  const document = ScreenDocument.safeParse(answer.value);
  return document.success
    ? { kind: 'loaded', document: document.data }
    : { kind: 'refused', refusal: undrawable };
}
