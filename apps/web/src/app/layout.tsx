import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/jetbrains-mono/400.css';
import './styles.css';
import type { Outcome } from '@edgar/contracts';
import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import {
  collapsedOf,
  projectsCookie,
  projectsOpenOf,
  sidebarCookie,
} from '#web/components/shell/fold';
import { Live } from '#web/components/shell/live';
import { ShellProvider } from '#web/components/shell/provider';
import { systemScript, themeCookie, themeOf } from '#web/components/shell/theme';
import { Toasts } from '#web/components/shell/toasts';
import { requestClient } from '#web/library/api/client';
import { accountOf, findRuns, type RunHit } from '#web/library/services/shell';

/** The tab title of every page. */
export const metadata: Metadata = { title: 'Edgar' };

/**
 * Finds runs for the command menu, on the server, as the person asking.
 * @param query The typed text.
 * @returns The runs found, or why edgard refused.
 */
async function searchRuns(query: string): Promise<Outcome<readonly RunHit[]>> {
  'use server';
  return findRuns(await requestClient(), query);
}

/**
 * The document around every page, drawn in the remembered appearance: the frame every page shares, with the account, the sidebar's remembered fold and the command menu, and the one toast pile.
 * Dark is a class on the root; the system setting is applied by a head script before the first paint, so the root's class may differ from the server's.
 * @param props The page.
 * @returns The document.
 */
export default async function Layout({ children }: { readonly children: ReactNode }) {
  const [client, incoming, jar] = await Promise.all([requestClient(), headers(), cookies()]);
  const account = await accountOf(client, incoming);
  const theme = themeOf(jar.get(themeCookie)?.value);
  return (
    <html lang="en" className={theme === 'dark' ? 'dark' : undefined} suppressHydrationWarning>
      {theme === 'system' ? (
        <head>
          <script dangerouslySetInnerHTML={{ __html: systemScript }} />
        </head>
      ) : null}
      <body>
        <ShellProvider
          accountName={account.name}
          accountDetail={account.detail}
          signOut={account.signOut}
          running={account.running}
          projects={account.projects}
          collapsed={collapsedOf(jar.get(sidebarCookie)?.value)}
          projectsOpen={projectsOpenOf(jar.get(projectsCookie)?.value)}
          theme={theme}
          searchRuns={searchRuns}
        >
          {children}
          <Live />
        </ShellProvider>
        <Toasts />
      </body>
    </html>
  );
}
