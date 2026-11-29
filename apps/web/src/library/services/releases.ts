import type { Client, Outcome } from '@edgar/contracts';
import type { Release, ReleasesData, Remote } from '@edgar/ui/screens';
import type { ReleasesAddress } from '#web/library/rules/address';
import { remoteOf } from '#web/library/rules/outcome';
import { releasesOf } from '#web/library/rules/releases';
import type { ListPage, PageMark } from '#web/library/services/settings';

/** The releases of the project shown, the projects the menu offers, and where the list stands. */
export type ReleasesLoad = {
  readonly releases: Remote<ReleasesData, 'unavailable'>;
  readonly project: string | undefined;
  readonly projects: readonly string[];
  readonly page: PageMark;
};

/** How many releases one page reads, the route's default. */
const pageSize = 10;

/**
 * Reads one page of a project's releases, newest first.
 * @param client The client for this request.
 * @param project The project.
 * @param cursor The cursor the page before gave, or undefined for the first page.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The releases of the page and the cursor of the next one, or the server's refusal.
 */
export async function releasePageOf(
  client: Client,
  project: string,
  cursor: string | undefined,
  now: Date,
  zone: string,
): Promise<Outcome<ListPage<Release>>> {
  const page = await client.call('releases', { project, cursor, limit: pageSize });
  return page.ok
    ? {
        ok: true,
        value: { rows: releasesOf(page.value, now, zone), nextCursor: page.value.nextCursor },
      }
    : page;
}

/**
 * Reads Releases: the projects the person sees from the run list, then the first page of releases of the project in the address, else of the first project.
 * @param client The client for this request.
 * @param address The project in the address.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The releases, the project shown and the projects offered; no releases are read when the person sees no project.
 */
export async function loadReleases(
  client: Client,
  address: ReleasesAddress,
  now: Date,
  zone: string,
): Promise<ReleasesLoad> {
  const runs = await client.call('runsList', { limit: 1 });
  const seen = runs.ok ? runs.value.projects : [];
  const project = address.project ?? seen[0];
  const projects = project === undefined || seen.includes(project) ? seen : [project, ...seen];
  if (project === undefined) {
    return {
      releases: remoteOf({ ok: true, value: { releases: [] } }),
      project,
      projects,
      page: { nextCursor: null, count: 0 },
    };
  }
  const page = await releasePageOf(client, project, undefined, now, zone);
  return {
    releases: remoteOf(page.ok ? { ok: true, value: { releases: page.value.rows } } : page),
    project,
    projects,
    page: page.ok
      ? { nextCursor: page.value.nextCursor, count: page.value.rows.length }
      : { nextCursor: null, count: 0 },
  };
}
