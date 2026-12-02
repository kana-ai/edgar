import type { ReactNode } from 'react';
import {
  AiBrain01Icon,
  FileCodeIcon,
  Icon,
  type IconSvgElement,
  Key01Icon,
  Mail01Icon,
  Notification01Icon,
  PaintBoardIcon,
  PauseCircleIcon,
  PlugSocketIcon,
  Settings01Icon,
  SquareLock02Icon,
  UserGroupIcon,
  UserIcon,
  Wallet01Icon,
  WorkHistoryIcon,
} from '#ui/icon/index';
import { Select } from '#ui/field/index';
import { cn } from '#ui/styling/index';
import type { SettingsPage } from './types';

type Link = readonly [SettingsPage, string, IconSvgElement];

/** The pages every member has, about their own account. */
const ACCOUNT = [
  ['profile', 'Profile', UserIcon],
  ['preferences', 'Preferences', PaintBoardIcon],
  ['notifications', 'Notifications', Mail01Icon],
  ['keys', 'Model keys', Key01Icon],
  ['connections', 'Connections', PlugSocketIcon],
] as const satisfies readonly Link[];

/** The pages only an admin has, about the whole workspace. */
const WORKSPACE = [
  ['general', 'General', Settings01Icon],
  ['members', 'Members', UserGroupIcon],
  ['signin', 'Sign-in', SquareLock02Icon],
  ['models', 'Model access', AiBrain01Icon],
  ['budgets', 'Budgets', Wallet01Icon],
  ['reminders', 'Reminders', Notification01Icon],
  ['pause', 'Pause new work', PauseCircleIcon],
  ['files', 'Files', FileCodeIcon],
  ['audit', 'Audit log', WorkHistoryIcon],
] as const satisfies readonly Link[];

/**
 * Names a page as the nav lists it.
 * @param page The page.
 * @returns Its label: "Members".
 */
export const pageLabelOf = (page: SettingsPage): string =>
  [...ACCOUNT, ...WORKSPACE].find(([id]) => id === page)?.[1] ?? page;

const HEADING =
  'm-0 flex h-6 items-center gap-1.5 px-2 text-label font-medium tracking-[0.5px] whitespace-nowrap text-muted uppercase';

export type SettingsNavProps = {
  page: SettingsPage;
  /** The pages to list, in the nav's order; every page when left out. */
  pages?: readonly SettingsPage[] | undefined;
  onPage: (page: SettingsPage) => void;
  /** Unknown while settings load. */
  members: number | undefined;
  paused: boolean;
};

/**
 * The settings sections beside the page, in two groups: Your account for every member, and Workspace, marked Admin, for the pages only an admin has; a group with none of the listed pages is left out.
 * @param props The page on screen, the pages to list, what a click opens, the member count and whether new work is paused.
 * @returns The settings navigation.
 */
export const SettingsNav = ({ page, pages, onPage, members, paused }: SettingsNavProps) => {
  const shown = (links: readonly Link[]) =>
    links.filter(([id]) => pages === undefined || pages.includes(id));
  const workspace = shown(WORKSPACE);
  return (
    <nav aria-label="Settings" className="flex flex-col gap-px ps-3 pe-2 pt-1 pb-4 max-md:hidden">
      <p className={HEADING}>Your account</p>
      {shown(ACCOUNT).map((link) => (
        <PageLink key={link[0]} link={link} page={page} onPage={onPage} />
      ))}
      {workspace.length === 0 ? null : (
        <>
          <p className={cn(HEADING, 'mt-3')}>
            Workspace
            <span className="inline-flex h-[18px] items-center rounded-chip bg-risk-soft px-[5px] text-[11px] leading-none font-medium tracking-normal text-risk normal-case">
              Admin
            </span>
          </p>
          {workspace.map((link) => (
            <PageLink key={link[0]} link={link} page={page} onPage={onPage}>
              {link[0] === 'members' && members !== undefined ? (
                <span className="ms-auto text-meta font-normal text-muted">{members}</span>
              ) : null}
              {link[0] === 'pause' && paused ? (
                <>
                  <span aria-hidden="true" className="ms-auto size-1.5 rounded-full bg-wait" />
                  <span className="sr-only">, paused</span>
                </>
              ) : null}
            </PageLink>
          ))}
        </>
      )}
    </nav>
  );
};

/**
 * The settings sections as one select, for a phone, where the section list beside the page has no room: "Workspace · Members".
 * @param props The page on screen, the pages to list and what a choice opens.
 * @returns The select, shown only below the tablet width.
 */
export const SettingsPicker = ({
  page,
  pages,
  onPage,
}: Pick<SettingsNavProps, 'page' | 'pages' | 'onPage'>) => {
  const options = [
    ...ACCOUNT.map(([id, label]) => ({ id, label: `Your account · ${label}` })),
    ...WORKSPACE.map(([id, label]) => ({ id, label: `Workspace · ${label}` })),
  ]
    .filter(({ id }) => pages === undefined || pages.includes(id))
    .map(({ id, label }) => ({ value: id, label }));
  return (
    <div className="px-4 pt-1 md:hidden">
      <Select
        label="Settings section"
        value={options.some((option) => option.value === page) ? page : ''}
        options={options}
        onValueChange={(next) => {
          const chosen = [...ACCOUNT, ...WORKSPACE].find(([id]) => id === next);
          if (chosen !== undefined) onPage(chosen[0]);
        }}
      />
    </div>
  );
};

type PageLinkProps = Pick<SettingsNavProps, 'page' | 'onPage'> & {
  link: Link;
  /** What the row shows after its label, such as a count. */
  children?: ReactNode | undefined;
};

/**
 * One page in the nav: its icon and label, marked when it is on screen.
 * @param props The page, the page on screen, what a click opens and what follows the label.
 * @returns The button.
 */
const PageLink = ({ link: [id, label, icon], page, onPage, children }: PageLinkProps) => (
  <button
    type="button"
    aria-current={id === page ? 'page' : undefined}
    onClick={() => {
      onPage(id);
    }}
    className={cn(
      'group flex h-7.5 cursor-pointer items-center gap-2 rounded-lg border-0 px-2 text-start text-body whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-focus',
      id === page
        ? 'bg-selected font-medium text-ink'
        : 'bg-transparent text-text hover-fine:hover:bg-hover',
    )}
  >
    <Icon icon={icon} size={16} className={id === page ? 'text-ink' : 'text-muted'} />
    {label}
    {children}
  </button>
);
