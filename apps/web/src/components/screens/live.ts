import { useEffect, useRef } from 'react';
import { follow, limited, pause, readNews, untilVisible } from '#web/components/shell/feed';
import { useRefresh } from '#web/components/shell/live';
import { threadFeed } from '#web/library/services/chat/live';

/**
 * Keeps Chat's open thread live: one feed loop for as long as Chat is open draws Chat again, at most once a second and never over a redraw still loading, whenever a run the thread waits on or is about changes, so an answer shows without a reload however often its runs move. Each fresh head (the first read, or after the tab was hidden) draws Chat again while an answer is still pending, which catches a change between drawing the page and reading the head.
 * @param pending The runs still answering in the open thread.
 * @param runId The run the thread is about, if any.
 * @returns Nothing; the loop stops when Chat closes.
 */
export function useLiveThread(pending: readonly string[], runId: string | undefined): void {
  const refresh = useRefresh();
  const latest = useRef({ pending, watched: pending });
  useEffect(() => {
    latest.current = { pending, watched: runId === undefined ? pending : [...pending, runId] };
  }, [pending, runId]);
  useEffect(() => {
    const controller = new AbortController();
    const again = limited(refresh, 1000);
    const io = {
      read: readNews,
      visible: () => document.visibilityState === 'visible',
      untilVisible,
      sleep: pause,
    };
    follow(
      threadFeed(io, () => latest.current, again.request),
      controller.signal,
    ).catch(reportError);
    return () => {
      controller.abort();
      again.cancel();
    };
  }, [refresh]);
}
