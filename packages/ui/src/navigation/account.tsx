import {
  ComputerIcon,
  Icon,
  type IconSvgElement,
  Logout01Icon,
  Moon02Icon,
  Settings01Icon,
  Sun03Icon,
  UnfoldMoreIcon,
  UserIcon,
} from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { Menu } from '#ui/surfaces/index';
import { Tooltip } from './tooltip';

/** How the app is drawn: following the system setting, or always light or dark. */
export type Theme = 'system' | 'light' | 'dark';

/** The appearances in the order every theme choice lists them. */
export const THEMES = [
  { value: 'system', title: 'System', icon: ComputerIcon },
  { value: 'light', title: 'Light', icon: Sun03Icon },
  { value: 'dark', title: 'Dark', icon: Moon02Icon },
] as const satisfies readonly { value: Theme; title: string; icon: IconSvgElement }[];

/** What the account row and its menu show and do. */
export type AccountProps = {
  accountName: string;
  accountDetail?: string | undefined;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  onSettings: () => void;
  onSignOut?: (() => void) | undefined;
  collapsed: boolean;
};

const ROW = 'py-[5px]';

/**
 * The appearance as one row: its name, then System, Light and Dark as icons, the chosen one pressed.
 * @param props The chosen appearance and what picks another.
 * @returns The row.
 */
const Appearance = ({ theme, onTheme }: Pick<AccountProps, 'theme' | 'onTheme'>) => (
  <Menu.Group className="flex h-[34px] items-center justify-between gap-2 ps-2.5 pe-1">
    <Menu.Label className="p-0 font-normal text-ink">Appearance</Menu.Label>
    <Menu.RadioGroup value={theme} className="flex gap-0.5 rounded-lg bg-hover p-0.5">
      {THEMES.map((choice) => (
        <Menu.IconRadioItem
          key={choice.value}
          value={choice.value}
          icon={choice.icon}
          title={choice.title}
          onClick={() => {
            onTheme(choice.value);
          }}
        />
      ))}
    </Menu.RadioGroup>
  </Menu.Group>
);

/**
 * The account menu: who is signed in, Settings, the appearance, then Sign out when the app can sign the person out. From the full sidebar it opens above the row, at least as wide; from the rail it opens beside it.
 * @param props The account, the chosen appearance, its handlers and whether the sidebar is a rail.
 * @returns The menu's popup.
 */
const AccountMenu = (props: AccountProps) => {
  const { accountName, accountDetail, collapsed, onSettings, onSignOut } = props;
  return (
    <Menu.Popup
      side={collapsed ? 'right' : 'top'}
      align={collapsed ? 'end' : 'start'}
      className={collapsed ? 'w-60' : 'w-(--anchor-width) min-w-60'}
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
      <Menu.Item
        lead={Settings01Icon}
        title="Settings"
        keys="⌘,"
        onClick={onSettings}
        className={ROW}
      />
      <Appearance theme={props.theme} onTheme={props.onTheme} />
      {onSignOut === undefined ? null : (
        <>
          <Menu.Separator />
          <Menu.Item lead={Logout01Icon} title="Sign out" onClick={onSignOut} className={ROW} />
        </>
      )}
    </Menu.Popup>
  );
};

/**
 * The signed-in person, pinned at the foot: one row with the name over the role that opens the account menu; on the rail a person icon named by the account.
 * @param props The account, the chosen appearance, the menu's handlers and whether the sidebar is a rail.
 * @returns The foot: the row and its menu.
 */
export const Account = (props: AccountProps) => {
  const { accountName, accountDetail, collapsed } = props;
  const trigger = (
    <Menu.Trigger
      aria-label={`Account menu: ${collapsed || accountDetail === undefined ? accountName : `${accountName} ${accountDetail}`}`}
      className={cn(
        'flex cursor-pointer items-center gap-2 rounded-[8px] border-0 bg-transparent text-start whitespace-nowrap',
        'outline-none transition-colors duration-140 ease-arrive motion-reduce:transition-none hover-fine:hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus data-[popup-open]:bg-hover',
        collapsed ? 'size-8 justify-center p-0' : 'h-10 w-full px-1.5',
      )}
    >
      {collapsed ? (
        <Icon icon={UserIcon} className="shrink-0 text-muted" />
      ) : (
        <>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-body leading-5 font-medium text-ink">{accountName}</span>{' '}
            {accountDetail === undefined ? null : (
              <span className="truncate text-meta leading-4 text-muted">{accountDetail}</span>
            )}
          </span>
          <Icon icon={UnfoldMoreIcon} size={14} className="shrink-0 text-faint" />
        </>
      )}
    </Menu.Trigger>
  );
  return (
    <div
      className={cn(
        'mt-2 shrink-0',
        collapsed ? 'self-center' : 'border-t border-dashed border-rule pt-1.5',
      )}
    >
      <Menu.Root>
        {collapsed ? <Tooltip label={accountName}>{trigger}</Tooltip> : trigger}
        <AccountMenu {...props} />
      </Menu.Root>
    </div>
  );
};
