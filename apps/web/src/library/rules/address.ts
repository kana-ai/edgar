import { ErrorsQuery, RunsQuery, routes, type InputOf } from '@edgar/contracts';
import type { FilterKey, HomeFilter, HomeMore, RunsTab } from '@edgar/ui/screens';
import type { z } from 'zod';
import { stageKeys, tabOf, windowKeys, type RunStage, type RunWindow } from './runs';

/** The Runs filters the address holds, each one checked: a project, a starter (`me` or an email), the person a run's card belongs to, a stage, a repository and a time window. */
export type RunsFilters = {
  readonly project?: string | undefined;
  readonly startedBy?: string | undefined;
  readonly ticketOwner?: string | undefined;
  readonly stage?: RunStage | undefined;
  readonly repository?: string | undefined;
  readonly when?: RunWindow | undefined;
};

/** The page sizes a list offers; a page of 10 rows is the default. */
const pageSizes = [10, 20, 50] as const;

/** A page size a list offers. */
export type PageSize = (typeof pageSizes)[number];

/** What the Runs address holds: the tab, the ticket searched for, the filters, and the page by its number from 1 and its size. */
export type RunsAddress = RunsFilters & {
  readonly tab: RunsTab;
  readonly ticket: string;
  readonly page: number;
  readonly size: PageSize;
};

/** The page a new tab, filter or search starts from. */
export const firstPage = { page: 1, size: 10 } as const satisfies Pick<
  RunsAddress,
  'page' | 'size'
>;

const filterKeys = [
  'project',
  'startedBy',
  'ticketOwner',
  'stage',
  'repository',
  'when',
] as const satisfies readonly FilterKey[];

/**
 * Builds the Runs address; empty and default values stay out of it.
 * @param address The tab, ticket, filters and page.
 * @returns The path with its query.
 */
export function runsHref(address: RunsAddress): string {
  const query = new URLSearchParams();
  if (address.tab !== 'all') query.set('tab', address.tab);
  if (address.ticket !== '') query.set('ticket', address.ticket);
  for (const key of filterKeys) {
    const value = address[key];
    if (value !== undefined) query.set(key, value);
  }
  if (address.page !== firstPage.page) query.set('page', String(address.page));
  if (address.size !== firstPage.size) query.set('size', String(address.size));
  const text = query.toString();
  return text === '' ? '/runs' : `/runs?${text}`;
}

/** The Runs tab and stage that hold each Home group: Waiting and Running have their own tab; Queued and Finished are a stage, since the Queued tab reads the engine's pending state. */
const groupPlaces = {
  waiting: { tab: 'waiting', stage: undefined },
  running: { tab: 'running', stage: undefined },
  queued: { tab: 'all', stage: 'queued' },
  finished: { tab: 'all', stage: 'finished' },
} as const satisfies Record<HomeMore, Pick<RunsAddress, 'tab' | 'stage'>>;

/**
 * Builds the Runs address that shows the whole of one Home group, in Home's project, and only the person's own runs when Home shows Mine.
 * shortcut: Finished on Runs holds every finished run, not only today's, until Runs has a since-midnight window.
 * @param group The Home group.
 * @param project The project Home shows, if one.
 * @param filter Whether Home shows everyone's runs or the person's own.
 * @returns The path with its query.
 */
export function seeAllHref(
  group: HomeMore,
  project: string | undefined,
  filter: HomeFilter,
): string {
  const startedBy = filter === 'mine' ? 'me' : undefined;
  return runsHref({ ...groupPlaces[group], ticket: '', ...firstPage, project, startedBy });
}

/**
 * Keeps a value its schema accepts.
 * @param schema The field's schema in the run list query.
 * @param value The raw value.
 * @returns The value, or undefined when absent or refused.
 */
function checked<T>(schema: z.ZodType<T>, value: string | undefined): T | undefined {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Reads the Runs filters, dropping any value the run list would refuse.
 * @param read Reads one filter's raw value.
 * @returns The filters.
 */
function filtersOf(read: (key: FilterKey) => string | undefined): RunsFilters {
  const { project, startedBy, ticketOwner, repository } = RunsQuery.shape;
  return {
    project: checked(project, read('project')),
    startedBy: checked(startedBy, read('startedBy')),
    ticketOwner: checked(ticketOwner, read('ticketOwner')),
    stage: stageKeys.find((stage) => stage === read('stage')),
    repository: checked(repository, read('repository')),
    when: windowKeys.find((window) => window === read('when')),
  };
}

/**
 * Sets or clears one Runs filter.
 * @param filters The filters now.
 * @param key The filter.
 * @param value Its new raw value, or undefined to clear it.
 * @returns The filters after the change.
 */
export function withFilter(
  filters: RunsFilters,
  key: FilterKey,
  value: string | undefined,
): RunsFilters {
  return filtersOf((name) => (name === key ? value : filters[name]));
}

/**
 * Reads a page number from the address: a whole number from 1, else the first page.
 * @param value The raw value.
 * @returns The page number.
 */
function pageOf(value: string | undefined): number {
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= 1 ? page : firstPage.page;
}

/**
 * Reads a page size from the address: one the list offers, else the default.
 * @param value The raw value.
 * @param fallback The size when the value is not one offered.
 * @returns The page size.
 */
export function sizeOf(value: string | undefined, fallback: PageSize = firstPage.size): PageSize {
  return pageSizes.find((size) => String(size) === value) ?? fallback;
}

/** Where a paged list is: the page from 1 and its size. */
export type Paging = { readonly page: number; readonly size: PageSize };

/**
 * Reads a paged list's page and size from the page's query.
 * @param query The query as Next hands it over.
 * @returns The page and its size.
 */
export function pagingOf(
  query: Readonly<Record<string, string | readonly string[] | undefined>>,
): Paging {
  return {
    page: pageOf(firstOf(query['page'])),
    size: sizeOf(firstOf(query['size'])),
  };
}

/**
 * Builds the Usage address; the first page and the default size stay out of it.
 * @param paging The page and its size.
 * @returns The path with its query.
 */
export function usageHref(paging: Paging): string {
  const query = new URLSearchParams();
  if (paging.page !== firstPage.page) query.set('page', String(paging.page));
  if (paging.size !== firstPage.size) query.set('size', String(paging.size));
  const text = query.toString();
  return text === '' ? '/usage' : `/usage?${text}`;
}

/**
 * Builds a feeder's address: its project, then its page; the first page and the default size stay out of it.
 * @param mount The mount id.
 * @param project The project shown.
 * @param paging The page and its size.
 * @returns The path with its query.
 */
export function feederHref(mount: string, project: string, paging: Paging): string {
  const query = new URLSearchParams({ project });
  if (paging.page !== firstPage.page) query.set('page', String(paging.page));
  if (paging.size !== firstPage.size) query.set('size', String(paging.size));
  return `/integrations/feeders/${encodeURIComponent(mount)}?${query.toString()}`;
}

/** What the Errors address holds: the log feeder and project kept, and the page. */
export type ErrorsAddress = Paging & {
  readonly source?: string | undefined;
  readonly project?: string | undefined;
};

/**
 * Reads the Errors address from the page's query; a log feeder or project the errors route would refuse is dropped.
 * @param query The query as Next hands it over.
 * @returns The filters and the page.
 */
export function errorsAddressOf(
  query: Readonly<Record<string, string | readonly string[] | undefined>>,
): ErrorsAddress {
  return {
    ...pagingOf(query),
    source: checked(ErrorsQuery.shape.source, firstOf(query['source'])),
    project: checked(ErrorsQuery.shape.project, firstOf(query['project'])),
  };
}

/**
 * Builds the Errors address; unset filters, the first page and the default size stay out of it.
 * @param address The filters and the page.
 * @returns The path with its query.
 */
export function errorsHref(address: ErrorsAddress): string {
  const query = new URLSearchParams();
  if (address.source !== undefined) query.set('source', address.source);
  if (address.project !== undefined) query.set('project', address.project);
  if (address.page !== firstPage.page) query.set('page', String(address.page));
  if (address.size !== firstPage.size) query.set('size', String(address.size));
  const text = query.toString();
  return text === '' ? '/errors' : `/errors?${text}`;
}

/** What the Home address holds: the project shown, and the run whose panel is open. */
export type HomeAddress = {
  readonly project?: string | undefined;
  readonly run?: string | undefined;
};

/**
 * Reads the Home address from the page's query; a project the run list would refuse is dropped.
 * @param query The query as Next hands it over.
 * @returns The project and the selected run.
 */
export function homeAddressOf(
  query: Readonly<Record<string, string | readonly string[] | undefined>>,
): HomeAddress {
  return {
    project: checked(RunsQuery.shape.project, firstOf(query['project'])),
    run: firstOf(query['run']),
  };
}

/**
 * Builds the Home address; what is unset stays out of it.
 * @param address The project and the selected run.
 * @returns The path with its query.
 */
export function homeHref(address: HomeAddress): string {
  const query = new URLSearchParams();
  if (address.project !== undefined) query.set('project', address.project);
  if (address.run !== undefined) query.set('run', address.run);
  const text = query.toString();
  return text === '' ? '/' : `/?${text}`;
}

/**
 * Reads the Runs address from the page's query.
 * @param query The query as Next hands it over.
 * @returns The tab, ticket, filters and page.
 */
export function runsAddressOf(
  query: Readonly<Record<string, string | readonly string[] | undefined>>,
): RunsAddress {
  return {
    tab: tabOf(firstOf(query['tab'])),
    ticket: firstOf(query['ticket']) ?? '',
    page: pageOf(firstOf(query['page'])),
    size: sizeOf(firstOf(query['size'])),
    ...filtersOf((key) => firstOf(query[key])),
  };
}

/**
 * Reads one query value the way Next hands it over; a repeated key keeps its first value.
 * @param value The raw value.
 * @returns The value, or undefined when absent.
 */
export function firstOf(value: string | readonly string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : value?.[0];
}

/**
 * Names the sidebar item of an extension screen's address: `x:<mount>:<screen>`, as the account's screens are listed.
 * @param mountId The mount in the address.
 * @param screenId The screen in the address.
 * @returns The item's id.
 */
export function screenItemId(mountId: string, screenId: string): string {
  return `x:${mountId}:${screenId}`;
}

/**
 * Names an extension screen from its address while no document names it, as on its refusal: `release-notes` reads "Release notes"; an address no screen could have reads "Edgar".
 * @param screenId The screen in the address.
 * @returns The title.
 */
export function screenTitleOf(screenId: string): string {
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(screenId)) return 'Edgar';
  const words = screenId.replaceAll('-', ' ');
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** The OAuth parameters of an MCP client's sign-in request, by the names the connection routes use. */
const connectionFields = {
  client_id: 'clientId',
  redirect_uri: 'redirectUri',
  response_type: 'responseType',
  code_challenge: 'codeChallenge',
  code_challenge_method: 'codeChallengeMethod',
  state: 'state',
} as const;

/**
 * Reads an MCP client's sign-in request from the consent page's address: each OAuth parameter it names, given once, under the route's names; any other parameter is left out.
 * @param query The address's query.
 * @returns The request, or undefined when a parameter is missing, repeated or not one EDGAR takes, such as a challenge that is not S256.
 */
export function connectionRequestOf(
  query: Readonly<Record<string, string | readonly string[] | undefined>>,
): InputOf<'connectionsCheck'> | undefined {
  const entries = Object.entries(connectionFields);
  if (entries.some(([name]) => Array.isArray(query[name]))) return undefined;
  const raw = Object.fromEntries(
    entries.flatMap(([name, key]) => {
      const value = query[name];
      return typeof value === 'string' ? [[key, value]] : [];
    }),
  );
  const parsed = routes.connectionsCheck.input.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}
