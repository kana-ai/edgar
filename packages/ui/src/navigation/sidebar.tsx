import { useEffect } from 'react';
import { Kbd } from '#ui/button/index';
import { Icon, Search01Icon, SidebarLeftIcon, SidebarRightIcon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { Account, type Theme } from './account';
import { type NavGroup, NavGroupList } from './nav-group';
import { Tooltip, TooltipGroup } from './tooltip';
import { Wordmark } from './wordmark';

export type SidebarProps = {
  /** Main first, then Workspace, then one group per extension under its name. */
  groups: readonly NavGroup[];
  /** The id of the item for the page on screen. */
  current?: string | undefined;
  homeHref: string;
  /** The signed-in person, as the app knows them. */
  accountName: string;
  /** A second line under the name in the account menu, such as the workspace role. */
  accountDetail?: string | undefined;
  /** The appearance the account menu shows as chosen. */
  theme: Theme;
  onSearch: () => void;
  /** Picks an appearance in the account menu. */
  onTheme: (theme: Theme) => void;
  /** Opens Settings from the account menu, or on ⌘,. */
  onSettings: () => void;
  /** Signs the person out from the account menu; without it the menu has no Sign out. */
  onSignOut?: (() => void) | undefined;
  /** Folds or unfolds the sidebar, from its control or ⌘\; without it there is neither. */
  onCollapse?: (() => void) | undefined;
  /** Folded to an icon rail; every control keeps its name and gets a tooltip. */
  collapsed?: boolean | undefined;
  className?: string | undefined;
};

const QUIET =
  'cursor-pointer border-0 bg-transparent outline-none transition-colors duration-140 ease-arrive motion-reduce:transition-none hover-fine:hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus';

/**
 * From anywhere on the page, calls `onCollapse` on ⌘\ and `onSettings` on ⌘, (Ctrl off Mac).
 * @param onCollapse Folds or unfolds the sidebar; ⌘\ does nothing without it.
 * @param onSettings Opens Settings.
 */
const useSidebarKeys = (onCollapse: (() => void) | undefined, onSettings: () => void) => {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const action =
        event.code === 'Backslash' || event.key === '\\'
          ? onCollapse
          : event.code === 'Comma' || event.key === ','
            ? onSettings
            : undefined;
      if (action === undefined) return;
      event.preventDefault();
      action();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onCollapse, onSettings]);
};

type PartProps = Pick<SidebarProps, 'homeHref' | 'onCollapse'> & { collapsed: boolean };

/**
 * The top row: the wordmark and the collapse control, or on the rail the control alone.
 * @param props Where the wordmark goes, the collapse handler and whether the sidebar is a rail.
 * @returns The row.
 */
const Head = ({ homeHref, onCollapse, collapsed }: PartProps) => (
  <div
    className={cn(
      'flex h-7 shrink-0 items-center',
      collapsed ? 'justify-center' : 'justify-between',
    )}
  >
    {collapsed ? null : (
      <a
        href={homeHref}
        aria-label="EDGAR, go to Home"
        className="inline-flex h-7.5 items-center rounded-[8px] px-1.5 text-ink outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <Wordmark />
      </a>
    )}
    {onCollapse === undefined ? null : (
      <Tooltip label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} keys={'⌘\\'}>
        <button
          type="button"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          onClick={onCollapse}
          className={cn(
            'inline-flex shrink-0 items-center justify-center rounded-[8px] text-muted',
            collapsed ? 'size-8' : 'size-7.5',
            QUIET,
          )}
        >
          <Icon icon={collapsed ? SidebarRightIcon : SidebarLeftIcon} />
        </button>
      </Tooltip>
    )}
  </div>
);

/**
 * The search field that opens the command menu; on the rail its icon, named Search.
 * @param props What it opens and whether the sidebar is a rail.
 * @returns The button.
 */
const SearchButton = ({
  onSearch,
  collapsed,
}: Pick<SidebarProps, 'onSearch'> & { collapsed: boolean }) => {
  const button = (
    <button
      type="button"
      onClick={onSearch}
      className={cn(
        'mt-3 flex shrink-0 cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-panel text-body whitespace-nowrap text-muted shadow-card',
        'outline-none focus-visible:ring-2 focus-visible:ring-focus',
        collapsed ? 'size-8 justify-center p-0' : 'h-7.5 w-full ps-2 pe-1.5',
      )}
    >
      <Icon icon={Search01Icon} className="shrink-0 text-faint" />
      <span className={collapsed ? 'sr-only' : 'flex-1 text-start'}>Search cards and runs</span>
      {collapsed ? null : <Kbd className="h-4.5 rounded-[4px] text-muted">⌘K</Kbd>}
    </button>
  );
  return collapsed ? (
    <Tooltip label="Search" keys="⌘K">
      {button}
    </Tooltip>
  ) : (
    button
  );
};

/**
 * The app's sidebar on the canvas: the wordmark, search, the nav groups and the account; folded, an icon rail.
 * @param props The groups, the item on screen, the account and the handlers.
 * @returns The sidebar.
 */
export const Sidebar = ({
  groups,
  current,
  homeHref,
  accountName,
  accountDetail,
  theme,
  onSearch,
  onTheme,
  onSettings,
  onSignOut,
  onCollapse,
  collapsed = false,
  className,
}: SidebarProps) => {
  useSidebarKeys(onCollapse, onSettings);
  return (
    <aside
      aria-label="Sidebar"
      className={cn(
        'flex min-h-0 flex-col pt-2.5 pb-2 text-ink',
        collapsed ? 'items-center px-2.5' : 'pr-2 pl-2.5',
        className,
      )}
    >
      <TooltipGroup delay={300}>
        <Head homeHref={homeHref} onCollapse={onCollapse} collapsed={collapsed} />
        <SearchButton onSearch={onSearch} collapsed={collapsed} />
        {groups.map((group) => (
          <NavGroupList key={group.label} group={group} current={current} collapsed={collapsed} />
        ))}
        <div className="flex-1" />
        <Account
          accountName={accountName}
          accountDetail={accountDetail}
          theme={theme}
          onTheme={onTheme}
          onSettings={onSettings}
          onSignOut={onSignOut}
          collapsed={collapsed}
        />
      </TooltipGroup>
    </aside>
  );
};
