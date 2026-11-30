'use client';

import { ReleasesScreen } from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import { useScreenNav } from '#web/components/shell/navigation';
import { useShell } from '#web/components/shell/provider';
import { releasesHref } from '#web/library/rules/address';
import type { ReleasesLoad } from '#web/library/services/releases';

/** The releases of the project shown, the projects offered, and the count on Home. */
export type ReleasesViewProps = ReleasesLoad & { readonly waitingCount: number };

/**
 * Releases wired to the router: the project lives in the address, the server reads every release of it, and the list pages in place.
 * shortcut: every environment shows together; add an environment filter once a project deploys to many.
 * @param props The releases and the projects.
 * @returns The Releases screen.
 */
export function ReleasesView(props: ReleasesViewProps) {
  const nav = useScreenNav();
  const { accountName } = useShell();
  const router = useRouter();
  return (
    <ReleasesScreen
      nav={nav}
      waitingCount={props.waitingCount}
      accountName={accountName}
      releases={props.releases}
      project={props.project}
      projects={props.projects}
      onProjectChange={(next) => {
        router.push(releasesHref({ project: next }));
      }}
      onRetry={() => {
        router.refresh();
      }}
    />
  );
}
