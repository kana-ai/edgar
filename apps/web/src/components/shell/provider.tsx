'use client';

import { CommandMenu, type Theme } from '@edgar/ui/navigation';
import { useRouter } from 'next/navigation';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { RunHit } from '#web/library/services/shell';
import { commandGroupsOf } from './commands';
import { sidebarCookieOf } from './fold';
import { followTheme, themeCookieOf } from './theme';

/** What every page's frame shares: the signed-in person, the sidebar's fold, the appearance and the command menu. */
type Shell = {
  readonly accountName: string;
  /** The account's workspace role, under its name in the account menu. */
  readonly accountDetail?: string | undefined;
  /** Where Sign out goes, when the person can sign out. */
  readonly signOut?: string | undefined;
  readonly collapsed: boolean;
  readonly theme: Theme;
  readonly onCollapse: () => void;
  readonly onSearch: () => void;
  readonly onTheme: (theme: Theme) => void;
};

const ShellContext = createContext<Shell>({
  accountName: 'Not signed in',
  collapsed: false,
  theme: 'system',
  onCollapse: () => undefined,
  onSearch: () => undefined,
  onTheme: () => undefined,
});

/** Finds runs for the typed text on the server. */
type SearchRuns = (query: string) => Promise<readonly RunHit[]>;

/**
 * Looks up the runs for the typed text a moment after typing stops; an older answer never replaces a newer one.
 * @param query The typed text.
 * @param search Finds runs on the server.
 * @returns The runs found for the text on screen.
 */
function useRunSearch(query: string, search: SearchRuns): readonly RunHit[] {
  const [found, setFound] = useState<{ readonly query: string; readonly runs: readonly RunHit[] }>({
    query: '',
    runs: [],
  });
  const wanted = query.trim();
  useEffect(() => {
    if (wanted === '') return undefined;
    let live = true;
    const timer = setTimeout(() => {
      search(wanted).then((runs) => {
        if (live) setFound({ query: wanted, runs });
      }, reportError);
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [wanted, search]);
  return found.query === wanted ? found.runs : [];
}

/**
 * Holds the chosen appearance, draws the page in it at once and follows the system setting while that is chosen.
 * @param initial The appearance the cookie remembered.
 * @returns The appearance and a way to choose another, remembered in its cookie.
 */
function useTheme(initial: Theme): readonly [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState(initial);
  useEffect(
    () =>
      followTheme(
        theme,
        document.documentElement.classList,
        matchMedia('(prefers-color-scheme: dark)'),
      ),
    [theme],
  );
  const choose = useCallback((next: Theme) => {
    document.cookie = themeCookieOf(next);
    setTheme(next);
  }, []);
  return [theme, choose];
}

/**
 * Holds the frame every page shares: the account, the sidebar's fold and the appearance, each remembered in a cookie, and the command menu on ⌘K or Search.
 * @param props The account, the fold and the appearance the cookies remembered, the run search and the page.
 * @returns The page inside the shared frame, with the command menu.
 */
export function ShellProvider(props: {
  readonly accountName: string;
  readonly accountDetail?: string | undefined;
  readonly signOut?: string | undefined;
  readonly collapsed: boolean;
  readonly theme: Theme;
  readonly searchRuns: SearchRuns;
  readonly children: ReactNode;
}) {
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(props.collapsed);
  const [theme, onTheme] = useTheme(props.theme);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const runs = useRunSearch(query, props.searchRuns);
  const shell = useMemo<Shell>(
    () => ({
      accountName: props.accountName,
      accountDetail: props.accountDetail,
      signOut: props.signOut,
      collapsed,
      theme,
      onTheme,
      onCollapse: () => {
        document.cookie = sidebarCookieOf(!collapsed);
        setCollapsed(!collapsed);
      },
      onSearch: () => {
        setOpen(true);
      },
    }),
    [props.accountName, props.accountDetail, props.signOut, collapsed, theme, onTheme],
  );
  return (
    <ShellContext value={shell}>
      {props.children}
      <CommandMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery('');
        }}
        groups={commandGroupsOf(runs)}
        onSelect={(item) => {
          router.push(item.id);
        }}
        onQueryChange={setQuery}
        placeholder="Search pages, or a run by its ticket or id"
      />
    </ShellContext>
  );
}

/**
 * Reads the frame every page shares.
 * @returns The account, the sidebar's fold, the appearance and the handlers.
 */
export function useShell(): Shell {
  return useContext(ShellContext);
}
