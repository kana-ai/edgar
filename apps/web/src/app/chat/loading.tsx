import { WORKSPACE } from '@edgar/ui/screens';
import { ChatView } from '#web/components/screens/chat';

/**
 * Chat while it loads: the screen's own skeletons.
 * @returns The loading Chat page.
 */
export default function Loading() {
  return (
    <ChatView
      threads={{ state: 'loading' }}
      thread={{ state: 'loading' }}
      selected={WORKSPACE}
      threadIds={{}}
      threadId={undefined}
      runId={undefined}
      pending={[]}
      banner={undefined}
      mentions={{ items: [], runIds: {} }}
      waitingCount={0}
      viewer={false}
    />
  );
}
