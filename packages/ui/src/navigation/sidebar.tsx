import { useEffect } from 'react';
import { Kbd } from '#ui/button/index';
import {
  ComputerIcon,
  Icon,
  type IconSvgElement,
  Logout01Icon,
  Moon02Icon,
  Search01Icon,
  Settings01Icon,
  SidebarLeftIcon,
  SidebarRightIcon,
  Sun03Icon,
  UnfoldMoreIcon,
  UserIcon,
} from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { Menu } from '#ui/surfaces/index';
import { type NavGroup, NavGroupList } from './nav-group';
import { Tooltip, TooltipGroup } from './tooltip';
import { Wordmark } from './wordmark';

/** How the app is drawn: following the system setting, or always light or dark. */
export type Theme = 'system' | 'light' | 'dark';

const THEMES = [
  { value: 'system', title: 'System', icon: ComputerIcon },
  { value: 'light', title: 'Light', icon: Sun03Icon },
  { value: 'dark', title: 'Dark', icon: Moon02Icon },
] as const satisfies readonly { value: Theme; title: string; icon: IconSvgElement }[];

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
  /** Opens Settings from the account menu. */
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
 * Calls `onCollapse` on ⌘\ (Ctrl+\ off Mac) from anywhere on the page.
 * @param onCollapse Folds or unfolds the sidebar; nothing listens without it.
 */
const useCollapseShortcut = (onCollapse: (() => void) | undefined) => {
  useEffect(() => {
    if (onCollapse === undefined) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Backslash' && event.key !== '\\') return;
      if (!(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      onCollapse();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onCollapse]);
};

type PartProps = Pick<SidebarProps, 'homeHref' | 'onCollapse'> & { collapsed: boolean };

/**
 * The top row: the wordmark and the collapse control, or on the rail the control alone.
 * @param props Where the wordmark goes, the collapse handler and whether the sidebar is a rail.
 * @returns The row.
 */
const Head = ({ homeHref, onCollapse, collapsed }: PartProps) => (
  <div className={cn('flex h-7 items-center', collapsed ? 'justify-center' : 'justify-between')}>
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
        'mt-3 flex cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-panel text-body whitespace-nowrap text-muted shadow-card',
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

type AccountProps = Pick<
  SidebarProps,
  'accountName' | 'accountDetail' | 'theme' | 'onTheme' | 'onSettings' | 'onSignOut'
> & {
  collapsed: boolean;
};

/**
 * The account menu: who is signed in, Settings, then the appearance as a radio choice with the current one ticked, then, on the rail, Sign out when the app can sign the person out; the full sidebar shows Sign out beside the name instead. Open from the full sidebar it is exactly as wide as its trigger; from the rail it opens beside it.
 * @param props The account, the chosen appearance, its handlers and whether the sidebar is a rail.
 * @returns The menu's popup.
 */
const AccountMenu = ({
  accountName,
  accountDetail,
  theme,
  onTheme,
  onSettings,
  onSignOut,
  collapsed,
}: AccountProps) => (
  <Menu.Popup
    side={collapsed ? 'right' : 'top'}
    align={collapsed ? 'end' : 'start'}
    className={collapsed ? 'w-60' : 'w-(--anchor-width)'}
  >
    <Menu.Group aria-label="Signed in as">
      <div className="flex flex-col px-2.5 pt-1.5 pb-2">
        <span className="truncate text-body font-medium text-ink">{accountName}</span>
        {accountDetail === undefined ? null : (
          <span className="truncate text-meta text-muted">{accountDetail}</span>
        )}
      </div>
    </Menu.Group>
    <Menu.Separator />
    <Menu.Item lead={Settings01Icon} title="Settings" onClick={onSettings} />
    <Menu.Separator />
    <Menu.Group>
      <Menu.Label>Appearance</Menu.Label>
      <Menu.RadioGroup value={theme}>
        {THEMES.map((choice) => (
          <Menu.RadioItem
            key={choice.value}
            value={choice.value}
            lead={choice.icon}
            title={choice.title}
            onClick={() => {
              onTheme(choice.value);
            }}
          />
        ))}
      </Menu.RadioGroup>
    </Menu.Group>
    {onSignOut === undefined || !collapsed ? null : (
      <>
        <Menu.Separator />
        <Menu.Item lead={Logout01Icon} title="Sign out" onClick={onSignOut} />
      </>
    )}
  </Menu.Popup>
);

/**
 * The signed-in person at the foot, opening the account menu, with Sign out beside the name when the app can sign the person out; on the rail a person icon named by the account, Sign out inside its menu.
 * @param props The account, the chosen appearance, the menu's handlers and whether the sidebar is a rail.
 * @returns The foot row: the button and its menu, and Sign out.
 */
const AccountButton = (props: AccountProps) => {
  const { accountName, collapsed, onSignOut } = props;
  const trigger = (
    <Menu.Trigger
      aria-label={`Account menu: ${accountName}`}
      className={cn(
        'flex items-center gap-[7px] rounded-[8px] text-start text-body font-medium whitespace-nowrap text-ink',
        collapsed ? 'size-8 justify-center self-center p-0' : 'h-8.5 w-full px-1.5',
        QUIET,
      )}
    >
      {collapsed ? (
        <Icon icon={UserIcon} className="shrink-0 text-muted" />
      ) : (
        <>
          <span className="min-w-0 flex-1 truncate">{accountName}</span>
          <Icon icon={UnfoldMoreIcon} size={14} className="text-faint" />
        </>
      )}
    </Menu.Trigger>
  );
  const menu = (
    <Menu.Root>
      {collapsed ? <Tooltip label={accountName}>{trigger}</Tooltip> : trigger}
      <AccountMenu {...props} />
    </Menu.Root>
  );
  if (collapsed) return menu;
  return (
    <div className="flex items-center gap-1 border-t border-dashed border-rule pt-1.5">
      <div className="min-w-0 flex-1">{menu}</div>
      {onSignOut === undefined ? null : (
        <button
          type="button"
          onClick={onSignOut}
          className={cn('h-7 shrink-0 rounded-[8px] px-1.5 text-meta text-muted', QUIET)}
        >
          Sign out
        </button>
      )}
    </div>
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
  useCollapseShortcut(onCollapse);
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
        <AccountButton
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
