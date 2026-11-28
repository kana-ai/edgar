import { AgentsView } from '#web/components/screens/agents';

/**
 * Agents while they load: the screen's own skeleton.
 * @returns The loading Agents page.
 */
export default function Loading() {
  return (
    <AgentsView agents={{ state: 'loading' }} projects={[]} access="viewer" waitingCount={0} />
  );
}
