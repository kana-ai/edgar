import { RunsView } from '#web/components/screens/runs';
import { firstPage } from '#web/library/rules/address';
import { choicesOf } from '#web/library/rules/runs';

/**
 * Runs while it loads: the screen's own skeleton.
 * @returns The loading Runs page.
 */
export default function Loading() {
  return (
    <RunsView
      runs={{ state: 'loading' }}
      choices={choicesOf(undefined, [], {})}
      notes={{}}
      address={{ tab: 'all', ticket: '', ...firstPage }}
      waitingCount={0}
      costs={false}
      viewer
    />
  );
}
