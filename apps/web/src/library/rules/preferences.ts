import type { SelectOption } from '@edgar/ui/field';

/** The cookie that keeps the zone this browser shows times in. */
export const zoneCookie = 'edgar-time-zone';

/** The cookie that keeps the page EDGAR opens on in this browser. */
export const startCookie = 'edgar-start-page';

/**
 * Tells whether times can be shown in a zone.
 * @param zone The IANA zone name.
 * @returns True for UTC and every zone the runtime knows.
 */
export function isZone(zone: string): boolean {
  return zone === 'UTC' || Intl.supportedValuesOf('timeZone').includes(zone);
}

/** The time zone choice that follows the workspace's zone. */
const workspaceChoice = 'workspace';

/** A page EDGAR can open on. */
export type StartPage = 'home' | 'runs' | 'chat';

/** Each start page's address and name, in the order Preferences lists them. */
const starts = {
  home: { path: '/', label: 'Home' },
  runs: { path: '/runs', label: 'Runs' },
  chat: { path: '/chat', label: 'Chat' },
} as const satisfies Record<StartPage, { readonly path: string; readonly label: string }>;

const startPages = ['home', 'runs', 'chat'] as const satisfies readonly StartPage[];

/** The start pages as Preferences offers them. */
export const startOptions: readonly SelectOption[] = startPages.map((page) => ({
  value: page,
  label: starts[page].label,
}));

/** What a browser chose in Preferences, each value checked: the zone times are shown in and the choice behind it, the workspace's zone, and the start page. */
export type Chosen = {
  readonly zone: string;
  /** `workspace`, or the zone chosen. */
  readonly zoneChoice: string;
  readonly workspaceZone: string;
  readonly startPage: StartPage;
};

/**
 * Reads a browser's preferences from their cookies; a value that is not a known choice falls back to the default.
 * @param zone The time zone cookie's value, when the browser sent one.
 * @param start The start page cookie's value, when the browser sent one.
 * @param workspaceZone The workspace's zone.
 * @returns The checked choices.
 */
export function chosenOf(
  zone: string | undefined,
  start: string | undefined,
  workspaceZone: string,
): Chosen {
  const own = zone !== undefined && isZone(zone) ? zone : undefined;
  return {
    zone: own ?? workspaceZone,
    zoneChoice: own ?? workspaceChoice,
    workspaceZone,
    startPage: startPages.find((page) => page === start) ?? 'home',
  };
}

/**
 * Lists the zones Preferences offers: the workspace's first, then UTC and every zone the runtime knows.
 * @param workspaceZone The workspace's zone.
 * @returns The options.
 */
export function zoneOptionsOf(workspaceZone: string): readonly SelectOption[] {
  const zones = new Set(['UTC', ...Intl.supportedValuesOf('timeZone')]);
  return [
    { value: workspaceChoice, label: `Workspace default · ${workspaceZone}` },
    ...[...zones].map((zone) => ({ value: zone, label: zone })),
  ];
}

/**
 * Builds the cookie that keeps one preference in this browser for a year.
 * @param name The cookie's name.
 * @param value The choice, one of the values Preferences offers.
 * @returns The cookie line for `document.cookie`.
 */
export function preferenceCookieOf(name: string, value: string): string {
  return `${name}=${value}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

/** The fetch sites of a request a sign-in page sends back to EDGAR; a typed address, a bookmark and a reload send `none` and stay where they are. */
const fromSignIn = new Set(['cross-site', 'same-site']);

/**
 * Finds where Home sends a browser that chose another start page: only when a sign-in page sends it back to EDGAR's bare address, so Home stays Home inside the app, on reload and from a bookmark.
 * shortcut: a browser that sends no `Sec-Fetch-Site` always gets Home; read a first-visit cookie when such browsers matter.
 * @param start The chosen start page.
 * @param fetchSite The request's `Sec-Fetch-Site` header.
 * @param query The address's query.
 * @returns The address to go to, or undefined to stay on Home.
 */
export function startRedirectOf(
  start: StartPage,
  fetchSite: string | null,
  query: Readonly<Record<string, unknown>>,
): string | undefined {
  if (start === 'home' || fetchSite === null || !fromSignIn.has(fetchSite)) return undefined;
  return Object.keys(query).length === 0 ? starts[start].path : undefined;
}
