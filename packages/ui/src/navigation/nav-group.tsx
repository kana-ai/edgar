import { type ComponentPropsWithRef, useId } from 'react';
import { Icon, type IconSvgElement } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { Tooltip } from './tooltip';

/** The colour of a project's dot in the sidebar. */
export type DotTone = 'run' | 'ok' | 'wait';

/** One link: its icon, or a coloured dot for a project, and an optional count. */
export type NavItem = {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  /** A small count after the label: the number, read with `meaning` (e.g. "waiting on you"), or `shown` in full when set (e.g. "2 wait on you"). */
  readonly count?:
    | { readonly value: number; readonly meaning: string; readonly shown?: string | undefined }
    | undefined;
} & ({ readonly icon: IconSvgElement } | { readonly dot: DotTone });

const DOT = { run: 'bg-run', ok: 'bg-ok', wait: 'bg-wait' } as const satisfies Record<
  DotTone,
  string
>;

/** A labelled run of items: the main nav, Workspace, or an extension's screens under its name. */
export type NavGroup = {
  /** Also the key, so it is unique in a sidebar. */
  readonly label: string;
  /** The main group has no visible heading; screen readers still hear its label. */
  readonly hideLabel?: boolean | undefined;
  readonly items: readonly NavItem[];
};

type NavGroupListProps = {
  group: NavGroup;
  current?: string | undefined;
  /** Icons only, each named by a tooltip; the labels stay for screen readers. */
  collapsed?: boolean | undefined;
};

type NavLinkProps = ComponentPropsWithRef<'a'> & {
  item: NavItem;
  selected: boolean;
  collapsed: boolean;
};

/**
 * One item: its icon, its label and its count, or on the rail the icon with a dot for the count.
 * @param props The item, whether its page is on screen, whether the sidebar is a rail, and what a tooltip adds to the link.
 * @returns The link.
 */
const NavLink = ({ item, selected, collapsed, ...trigger }: NavLinkProps) => (
  <a
    {...trigger}
    href={item.href}
    aria-current={selected ? 'page' : undefined}
    className={cn(
      'group/ni relative flex items-center gap-2 rounded-[8px] text-body whitespace-nowrap text-text no-underline',
      collapsed ? 'size-8 justify-center' : 'h-7.5 px-1.5',
      'transition-colors duration-140 ease-arrive motion-reduce:transition-none',
      'outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset',
      selected
        ? 'bg-selected font-medium text-ink'
        : 'hover-fine:hover:bg-hover hover-fine:hover:text-ink',
    )}
  >
    {'icon' in item ? (
      <Icon
        icon={item.icon}
        className={cn(
          'shrink-0 transition-colors duration-140 motion-reduce:transition-none',
          selected ? 'text-ink' : 'text-muted hover-fine:group-hover/ni:text-ink',
        )}
      />
    ) : (
      <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
        <span className={cn('size-1.5 rounded-full', DOT[item.dot])} />
      </span>
    )}
    <span className={collapsed ? 'sr-only' : 'min-w-0 flex-1 truncate'}>{item.label}</span>
    {item.count === undefined ? null : (
      <span className={collapsed ? 'sr-only' : 'text-meta font-normal text-muted'}>
        {item.count.shown ?? (
          <>
            {item.count.value}
            <span className="sr-only">{` ${item.count.meaning}`}</span>
          </>
        )}
      </span>
    )}
    {collapsed && item.count !== undefined ? (
      <span aria-hidden className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-ink" />
    ) : null}
  </a>
);

/**
 * A group's heading and links; on the rail the heading hides and each link gets a tooltip.
 * @param props The group, the item on screen and whether the sidebar is a rail.
 * @returns The group's navigation.
 */
export const NavGroupList = ({ group, current, collapsed = false }: NavGroupListProps) => {
  const labelId = useId();
  return (
    <nav
      className={cn('mt-3 flex flex-col gap-px', collapsed && 'items-center')}
      {...(group.hideLabel === true || collapsed
        ? { 'aria-label': group.label }
        : { 'aria-labelledby': labelId })}
    >
      {group.hideLabel === true || collapsed ? null : (
        <p
          id={labelId}
          className="mt-1 mb-1 px-1.5 text-[12.5px] leading-4 whitespace-nowrap text-muted"
        >
          {group.label}
        </p>
      )}
      {group.items.map((item) => {
        const link = (
          <NavLink key={item.id} item={item} selected={item.id === current} collapsed={collapsed} />
        );
        return collapsed ? (
          <Tooltip key={item.id} label={item.label}>
            {link}
          </Tooltip>
        ) : (
          link
        );
      })}
    </nav>
  );
};
