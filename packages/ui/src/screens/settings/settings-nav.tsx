import {
  FileCodeIcon,
  Icon,
  type IconSvgElement,
  Key01Icon,
  Notification01Icon,
  PauseCircleIcon,
  Settings01Icon,
  UserGroupIcon,
  Wallet01Icon,
} from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import type { SettingsPage } from './types';

const PAGES = [
  ['general', 'General', Settings01Icon],
  ['members', 'Members', UserGroupIcon],
  ['budgets', 'Budgets', Wallet01Icon],
  ['keys', 'Model keys', Key01Icon],
  ['reminders', 'Reminders', Notification01Icon],
  ['pause', 'Pause new work', PauseCircleIcon],
  ['files', 'Files', FileCodeIcon],
] as const satisfies readonly (readonly [SettingsPage, string, IconSvgElement])[];

export type SettingsNavProps = {
  page: SettingsPage;
  /** The pages to list, in the nav's order; every page when left out. */
  pages?: readonly SettingsPage[] | undefined;
  onPage: (page: SettingsPage) => void;
  /** Unknown while settings load. */
  members: number | undefined;
  paused: boolean;
};

/** The settings sections beside the page; each one names a part of edgar.toml or the database. */
export const SettingsNav = ({ page, pages, onPage, members, paused }: SettingsNavProps) => (
  <nav aria-label="Settings" className="flex flex-col gap-px ps-3 pe-2 pt-1 pb-4">
    {PAGES.filter(([id]) => pages === undefined || pages.includes(id)).map(([id, label, icon]) => (
      <button
        key={id}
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
        {id === 'members' && members !== undefined ? (
          <span className="ms-auto text-meta font-normal text-muted">{members}</span>
        ) : null}
        {id === 'pause' && paused ? (
          <>
            <span aria-hidden="true" className="ms-auto size-1.5 rounded-full bg-wait" />
            <span className="sr-only">, paused</span>
          </>
        ) : null}
      </button>
    ))}
  </nav>
);
