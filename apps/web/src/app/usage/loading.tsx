import { UsageView } from '#web/components/screens/usage';

/**
 * Usage while it loads: the screen's own skeleton.
 * @returns The loading Usage page.
 */
export default function Loading() {
  return <UsageView usage={{ state: 'loading' }} runIds={{}} waitingCount={0} />;
}
