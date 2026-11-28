import type { ReactNode } from 'react';
import { MenuButton } from './drawer';

export type PageHeaderProps = {
  /** The title, tabs and filters on the left. */
  children: ReactNode;
  /** Meta or actions on the right. */
  end?: ReactNode | undefined;
};

/** The 48px row on top of every page; below 768px it starts with the menu button that opens the sidebar. */
export const PageHeader = ({ children, end }: PageHeaderProps) => (
  <header className="flex h-12 shrink-0 items-center justify-between gap-3 ps-5 pe-3 max-md:ps-3">
    <div className="flex min-w-0 items-center gap-1.5">
      <MenuButton />
      {children}
    </div>
    {end === undefined ? null : <div className="flex shrink-0 items-center gap-1.5">{end}</div>}
  </header>
);

export type CrumbProps = {
  parent: string;
  /** Where the parent goes; a link the app routes. */
  parentHref: string;
  current: ReactNode;
  after?: ReactNode | undefined;
};

/** "Runs / Add an audit log export", then a status chip. */
export const Crumb = ({ parent, parentHref, current, after }: CrumbProps) => (
  <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-body text-muted">
    <a
      href={parentHref}
      className="rounded-[4px] text-muted no-underline outline-none hover-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
    >
      {parent}
    </a>
    <span className="text-faint" aria-hidden="true">
      /
    </span>
    <h1 className="m-0 truncate text-body font-medium text-ink">{current}</h1>
    {after}
  </nav>
);
