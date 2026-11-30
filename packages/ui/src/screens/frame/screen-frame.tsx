import type { MouseEvent, ReactNode } from 'react';
import { type NavGroup, Sidebar } from '#ui/navigation/index';
import { AppShell, type FrameNotice } from '#ui/shell/index';
import { FrameDrawer } from './drawer';
import { HREF, navGroups, projectGroups, type ScreenNav } from './nav';

export type ScreenFrameProps = {
  /** The selected sidebar item: a ScreenId, or the id of an extension's screen. */
  current: string;
  /** The Home count in the sidebar; 0 hides it. */
  waitingCount: number;
  /** Extensions that need attention, counted on Integrations; 0 hides it. */
  attentionCount?: number | undefined;
  /** Screens that extensions add, each group under its extension's name. */
  extensions?: readonly NavGroup[] | undefined;
  /** The signed-in person at the foot of the sidebar, as the app knows them. */
  accountName: string;
  nav: ScreenNav;
  /** The right-hand panel, beside the page. */
  detail?: ReactNode | undefined;
  /** A page-wide notice, e.g. a lost connection, frames the whole app. */
  notice?: FrameNotice | undefined;
  children: ReactNode;
};

/** Hands in-app links to the router instead of loading a page. */
const routeLinks = (nav: ScreenNav) => (event: MouseEvent<HTMLElement>) => {
  if (!(event.target instanceof Element)) return;
  const href = event.target.closest('a')?.getAttribute('href');
  if (href === null || href === undefined || !href.startsWith('/')) return;
  event.preventDefault();
  nav.onNavigate(href);
};

type FrameSidebarProps = Pick<
  ScreenFrameProps,
  'current' | 'waitingCount' | 'attentionCount' | 'extensions' | 'accountName' | 'nav'
> & {
  /** Closes the drawer that holds this sidebar; left out beside the page. */
  close?: (() => void) | undefined;
};

/**
 * The sidebar with its links handed to the router: beside the page it folds; in the drawer it is always open, and a link, Search or Settings closes the drawer first.
 * @param props The selected item, the counts, the account, the navigation and the drawer's close.
 * @returns The sidebar.
 */
const FrameSidebar = ({
  current,
  waitingCount,
  attentionCount,
  extensions = [],
  accountName,
  nav,
  close,
}: FrameSidebarProps) => {
  const closing = (action: () => void) =>
    close === undefined
      ? action
      : () => {
          close();
          action();
        };
  return (
    <div
      role="presentation"
      className="flex min-h-0 flex-1 flex-col"
      onClick={(event) => {
        routeLinks(nav)(event);
        if (event.target instanceof Element && event.target.closest('a') !== null) close?.();
      }}
    >
      <Sidebar
        className="flex-1"
        groups={[
          ...navGroups({ waiting: waitingCount, attention: attentionCount, running: nav.running }),
          ...projectGroups(
            nav.projects ?? [],
            nav.onProjects === undefined
              ? undefined
              : { open: nav.projectsOpen ?? true, onToggle: nav.onProjects },
          ),
          ...extensions,
        ]}
        current={current}
        homeHref={HREF.home}
        accountName={accountName}
        accountDetail={nav.accountDetail}
        theme={nav.theme}
        onSearch={closing(nav.onSearch)}
        onTheme={nav.onTheme}
        onSettings={closing(nav.onSettings)}
        onSignOut={nav.onSignOut === undefined ? undefined : closing(nav.onSignOut)}
        onCollapse={close === undefined ? nav.onCollapse : undefined}
        collapsed={close === undefined ? nav.collapsed : false}
      />
    </div>
  );
};

/**
 * The app around every screen: the sidebar on the canvas, folded to a rail when `nav.collapsed`, the page panel and an optional side panel. Below 768px the sidebar leaves the canvas for a drawer that each page header's menu button opens.
 * @param props The selected item, the counts, the account, the navigation, the side panel, the notice and the page.
 * @returns The framed screen.
 */
export const ScreenFrame = ({ detail, notice, children, ...sidebar }: ScreenFrameProps) => (
  <FrameDrawer sidebar={(close) => <FrameSidebar {...sidebar} close={close} />}>
    <AppShell
      collapsed={sidebar.nav.collapsed}
      detail={detail}
      notice={notice}
      sidebar={<FrameSidebar {...sidebar} />}
    >
      <div
        role="presentation"
        className="flex min-h-0 flex-1 flex-col"
        onClick={routeLinks(sidebar.nav)}
      >
        {children}
      </div>
    </AppShell>
  </FrameDrawer>
);
