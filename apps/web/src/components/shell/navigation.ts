'use client';

import type { ScreenNav } from '@edgar/ui/screens';
import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import { useShell } from './provider';

/**
 * Hands the sidebar and the screens' links to the Next router, search to the command menu and the fold to the shared frame. Sign out loads its address as a whole page, since the sign-in proxy, not the app, answers it.
 * @returns The screens' navigation.
 */
export function useScreenNav(): ScreenNav {
  const router = useRouter();
  const {
    accountDetail,
    signOut,
    running,
    projects,
    collapsed,
    onCollapse,
    projectsOpen,
    onProjects,
    onSearch,
    theme,
    onTheme,
  } = useShell();
  return useMemo(
    () => ({
      onNavigate: (href: string) => {
        router.push(href);
      },
      onSearch,
      onSettings: () => {
        router.push('/settings');
      },
      onTheme,
      theme,
      onCollapse,
      collapsed,
      accountDetail,
      running,
      projects,
      projectsOpen,
      onProjects,
      onSignOut:
        signOut === undefined
          ? undefined
          : () => {
              window.location.assign(signOut);
            },
    }),
    [
      router,
      accountDetail,
      signOut,
      running,
      projects,
      collapsed,
      onCollapse,
      projectsOpen,
      onProjects,
      onSearch,
      theme,
      onTheme,
    ],
  );
}

/**
 * Copies text to the clipboard and says so in a toast, or says it could not.
 * @param text The text to copy.
 * @param done The toast's words once copied.
 * @param show Shows a toast.
 */
export function copyText(
  text: string,
  done: string,
  show: (title: string, failed: boolean) => void,
): void {
  navigator.clipboard.writeText(text).then(
    () => {
      show(done, false);
    },
    () => {
      show('The browser did not allow copying.', true);
    },
  );
}
