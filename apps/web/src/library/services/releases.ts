import type { Client } from '@edgar/contracts';
import type { ReleasesData, Remote } from '@edgar/ui/screens';
import { everyPage } from '#web/library/api/pages';
import type { ReleasesAddress } from '#web/library/rules/address';
import { remoteOf } from '#web/library/rules/outcome';
import { releasesOf } from '#web/library/rules/releases';

/** The releases of the project shown and the projects the menu offers. */
export type ReleasesLoad = {
  readonly releases: Remote<ReleasesData, 'unavailable'>;
  readonly project: string | undefined;
  readonly projects: readonly string[];
};

/**
 * Reads Releases: the projects the person sees from the run list, then every release of the project in the address, else of the first project.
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
    };
  }
  const pages = await everyPage(async (cursor) =>
    client.call('releases', { project, limit: 50, ...(cursor === undefined ? {} : { cursor }) }),
  );
  const releases = pages.ok ? pages.value.flatMap((page) => releasesOf(page, now, zone)) : [];
  return {
    releases: remoteOf(pages.ok ? { ok: true, value: { releases } } : pages),
    project,
    projects,
  };
}
