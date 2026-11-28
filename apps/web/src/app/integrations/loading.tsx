import { IntegrationsView } from '#web/components/screens/integrations';

/**
 * Integrations while it loads: the screen's own skeleton.
 * @returns The loading Integrations page.
 */
export default function Loading() {
  return (
    <IntegrationsView
      integrations={{ state: 'loading' }}
      page={{ nextCursor: null, count: 0 }}
      choices={[]}
      canManage={false}
      waitingCount={0}
    />
  );
}
