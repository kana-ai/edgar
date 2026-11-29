import { RunView } from '#web/components/screens/run';

/**
 * A run while it loads: the screen's own skeleton.
 * @returns The loading Run page.
 */
export default function Loading() {
  return (
    <RunView
      kind="page"
      run={{ state: 'loading' }}
      version={0}
      approval={undefined}
      history={undefined}
      turnsCursor={null}
      runId=""
      waitingCount={0}
      viewer
    />
  );
}
