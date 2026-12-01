import { FeederView } from '#web/components/screens/feeder';

/**
 * A feeder while it loads: the screen's own skeleton.
 * @returns The loading feeder page.
 */
export default function Loading() {
  return <FeederView feeder={{ state: 'loading' }} waitingCount={0} />;
}
