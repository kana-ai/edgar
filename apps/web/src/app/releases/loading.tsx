import { ReleasesView } from '#web/components/screens/releases';

/**
 * Releases while it loads: the screen's own skeleton.
 * @returns The loading Releases page.
 */
export default function Loading() {
  return (
    <ReleasesView
      releases={{ state: 'loading' }}
      project={undefined}
      projects={[]}
      page={{ nextCursor: null, count: 0 }}
      waitingCount={0}
    />
  );
}
