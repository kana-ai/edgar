'use client';

import { type Release, ReleasesScreen, type ReleasesData, type Remote } from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import { usePages } from '#web/components/shell/pages';
import { useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { loadReleasePage } from '#web/library/actions/releases/page';
import { releasesHref } from '#web/library/rules/address';
import type { ReleasesLoad } from '#web/library/services/releases';

/** The releases of the project shown, the projects offered, where the list stands, and the count on Home. */
export type ReleasesViewProps = ReleasesLoad & { readonly waitingCount: number };

/**
 * Puts the releases loaded after the first page under it.
 * @param releases The first page as the server drew it.
 * @param later The releases loaded since.
 * @returns Every release loaded; a page still loading or refused is kept as it is.
 */
function withLater(
  releases: Remote<ReleasesData, 'unavailable'>,
  later: readonly Release[],
): Remote<ReleasesData, 'unavailable'> {
  if (releases.state === 'loading' || !releases.result.ok) return releases;
  const value = { releases: [...releases.result.value.releases, ...later] };
  return { state: 'loaded', result: { ok: true, value } };
}

/**
 * Releases wired to the router: the project lives in the address, so the server draws its first page, and Load more reads older releases in place.
 * shortcut: every environment shows together; add an environment filter once a project deploys to many.
 * @param props The releases and the projects.
 * @returns The Releases screen.
 */
export function ReleasesView(props: ReleasesViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  const { project } = props;
  const later = usePages(props.releases, props.page, async (cursor) =>
    project === undefined
      ? { ok: true, value: { rows: [], nextCursor: null } }
      : loadReleasePage(project, cursor),
  );
  return (
    <ReleasesScreen
      nav={nav}
      waitingCount={props.waitingCount}
      accountName={accountName}
      releases={withLater(props.releases, later.rows)}
      project={project}
      projects={props.projects}
      onProjectChange={(next) => {
        router.push(releasesHref({ project: next }));
      }}
      more={later.more}
      onRetry={() => {
        router.refresh();
      }}
    />
  );
}
