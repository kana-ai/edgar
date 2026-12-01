'use client';

import type { Outcome } from '@edgar/contracts';
import { CommandMenu, type NavItem, type Theme } from '@edgar/ui/navigation';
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
import { preferenceCookieOf } from '#web/library/rules/preferences';
import { followTheme, themeCookie } from './theme';

/** What every page's frame shares: the signed-in person, the sidebar's fold, the appearance and the command menu. */
type Shell = {
  readonly accountName: string;
  /** The account's workspace role, under its name in the account menu. */
  readonly accountDetail?: string | undefined;
  /** Where Sign out goes, when the person can sign out. */
  readonly signOut?: string | undefined;
  /** Runs running that the person can see. */
  readonly running?: number | undefined;
  /** Whether the person may see costs, and so Usage, Agents and Integrations: only a workspace Admin. */
  readonly costs: boolean;
  /** The extension screens the person may open, at the end of Build. */
  readonly screens: readonly NavItem[];
  readonly collapsed: boolean;
  readonly theme: Theme;
  readonly onCollapse: () => void;
  readonly onSearch: () => void;
  readonly onTheme: (theme: Theme) => void;
};

const ShellContext = createContext<Shell>({
  accountName: 'Not signed in',
  costs: false,
  screens: [],
  collapsed: false,
  theme: 'system',
  onCollapse: () => undefined,
  onSearch: () => undefined,
  onTheme: () => undefined,
});

/** Finds runs for the typed text on the server. */
type SearchRuns = (query: string) => Promise<Outcome<readonly RunHit[]>>;

/** The runs found for the text on screen, and whether the search failed, so the menu can say so. */
type RunSearch = { readonly runs: readonly RunHit[]; readonly failed: boolean };

/** What a search finds before it answers: nothing, and no failure. */
const unanswered: RunSearch = { runs: [], failed: false };

/**
 * Looks up the runs for the typed text a moment after typing stops; an older answer never replaces a newer one.
 * @param query The typed text.
 * @param search Finds runs on the server.
 * @returns The runs found for the text on screen, and whether that search failed.
 */
function useRunSearch(query: string, search: SearchRuns): RunSearch {
  const [found, setFound] = useState<{ readonly query: string; readonly search: RunSearch }>({
    query: '',
    search: unanswered,
  });
  const wanted = query.trim();
  useEffect(() => {
    if (wanted === '') return undefined;
    let live = true;
    const timer = setTimeout(() => {
      search(wanted).then((outcome) => {
        if (!live) return;
        setFound({
          query: wanted,
          search: outcome.ok ? { runs: outcome.value, failed: false } : { runs: [], failed: true },
        });
      }, reportError);
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [wanted, search]);
  return found.query === wanted ? found.search : unanswered;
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
    document.cookie = preferenceCookieOf(themeCookie, next);
    setTheme(next);
  }, []);
  return [theme, choose];
}

/**
 * Holds the frame every page shares: the account, the sidebar's fold and the appearance, each remembered in a cookie, and the command menu on ⌘K or Search.
 * @param props The account, its running counts and the extension screens it may open, the fold and the appearance the cookies remembered, the run search and the page.
 * @returns The page inside the shared frame, with the command menu.
 */
export function ShellProvider(props: {
  readonly accountName: string;
  readonly accountDetail?: string | undefined;
  readonly signOut?: string | undefined;
  readonly running?: number | undefined;
  /** Whether the person may see costs, and so Usage, Agents and Integrations: only a workspace Admin. */
  readonly costs: boolean;
  readonly screens: readonly NavItem[];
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
  const search = useRunSearch(query, props.searchRuns);
  const shell = useMemo<Shell>(
    () => ({
      accountName: props.accountName,
      accountDetail: props.accountDetail,
      signOut: props.signOut,
      running: props.running,
      costs: props.costs,
      screens: props.screens,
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
    [
      props.accountName,
      props.accountDetail,
      props.signOut,
      props.running,
      props.costs,
      props.screens,
      collapsed,
      theme,
      onTheme,
    ],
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
        groups={commandGroupsOf(search.runs, props.costs, props.screens)}
        onSelect={(item) => {
          router.push(item.id);
        }}
        onQueryChange={setQuery}
        placeholder="Search pages, or a run by its ticket or id"
        note={
          search.failed
            ? 'Run search didn’t answer. Pages still work; try again in a moment.'
            : undefined
        }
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
