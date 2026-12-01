import { ErrorsView } from '#web/components/screens/errors';

/**
 * The Errors page while it loads: the screen's own skeleton.
 * @returns The loading Errors page.
 */
export default function Loading() {
  return <ErrorsView errors={{ state: 'loading' }} waitingCount={0} />;
}
