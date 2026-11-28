'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useTransition } from 'react';
import { follow, limited, pause, readNews, untilVisible, watchOf, type Feed } from './feed';

/** How long a refresh may take to land before it counts as landed anyway, so a refresh React never reports cannot stop a live page for good. */
const landingLimit = 10_000;

/**
 * Refreshes the page in a transition and tells when that refresh landed on screen, so a live page asks for the next one only then.
 * @returns The refresh, resolving once the page shows what it loaded.
 */
export function useRefresh(): () => Promise<void> {
  const router = useRouter();
  const [refreshing, start] = useTransition();
  const landing = useRef<(() => void)[]>([]);
  useEffect(() => {
    if (!refreshing) for (const landed of landing.current.splice(0)) landed();
  }, [refreshing]);
  return useCallback(
    () =>
      new Promise<void>((landed) => {
        landing.current.push(landed);
        setTimeout(landed, landingLimit);
        start(() => {
          router.refresh();
        });
      }),
    [router],
  );
}

/**
 * Keeps the page on screen up to date without a reload: it follows the event feed and refreshes the page, at most once a second and never over a refresh still loading, when a change names what the page shows, or when the tab is shown again after a pause.
 * @returns Nothing on screen.
 */
export function Live(): null {
  const pathname = usePathname();
  const refreshPage = useRefresh();
  const shown = useRef(pathname);
  useEffect(() => {
    shown.current = pathname;
  }, [pathname]);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = limited(refreshPage, 1000);
    const feed: Feed = {
      read: readNews,
      visible: () => document.visibilityState === 'visible',
      untilVisible,
      sleep: pause,
      changed: (changes) => {
        const watch = watchOf(shown.current);
        if (watch !== undefined && changes.some(watch)) refresh.request();
      },
      resumed: () => {
        if (watchOf(shown.current) !== undefined) refresh.request();
      },
    };
    follow(feed, controller.signal).catch(reportError);
    return () => {
      controller.abort();
      refresh.cancel();
    };
  }, [refreshPage]);
  return null;
}
