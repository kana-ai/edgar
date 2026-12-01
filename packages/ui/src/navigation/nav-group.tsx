import { type ComponentPropsWithRef, useEffect, useId, useRef } from 'react';
import { ArrowDown01Icon, Icon, type IconSvgElement } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { Scroller } from '#ui/surfaces/index';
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
  /** Makes the heading a button that shows or hides the items; left out, the items always show. */
  readonly fold?: { readonly open: boolean; readonly onToggle: () => void } | undefined;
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

type HeadingProps = {
  id: string;
  label: string;
  fold: NavGroup['fold'];
  itemsId: string;
};

/**
 * A group's heading: its name, or, when the group folds, a button with a chevron that shows or hides the items.
 * @param props The heading's id, the group's name, its fold and the id of the items it controls.
 * @returns The heading.
 */
const Heading = ({ id, label, fold, itemsId }: HeadingProps) =>
  fold === undefined ? (
    <p
      id={id}
      className="mt-1 mb-1 px-1.5 text-label font-medium tracking-[0.5px] whitespace-nowrap text-muted uppercase"
    >
      {label}
    </p>
  ) : (
    <button
      type="button"
      id={id}
      aria-expanded={fold.open}
      aria-controls={itemsId}
      onClick={fold.onToggle}
      className={cn(
        'mt-1 mb-1 flex cursor-pointer items-center gap-1 self-start rounded-[6px] border-0 bg-transparent px-1.5 text-label font-medium tracking-[0.5px] whitespace-nowrap text-muted uppercase',
        'transition-colors duration-140 ease-arrive motion-reduce:transition-none hover-fine:hover:text-ink',
        'outline-none focus-visible:ring-2 focus-visible:ring-focus',
      )}
    >
      {label}
      <Icon
        icon={ArrowDown01Icon}
        size={14}
        className={cn(
          'transition-transform duration-140 ease-arrive motion-reduce:transition-none',
          !fold.open && '-rotate-90',
        )}
      />
    </button>
  );

type ItemsProps = {
  id: string;
  group: NavGroup;
  current: string | undefined;
  collapsed: boolean;
};

/**
 * A group's links, each with a tooltip on the rail.
 * @param props The id the heading controls, the group, the item on screen and whether the sidebar is a rail.
 * @returns The links.
 */
const Items = ({ id, group, current, collapsed }: ItemsProps) => (
  <div id={id} className={cn('flex flex-col gap-px', collapsed && 'items-center')}>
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
  </div>
);

/**
 * Scrolls the link of the page on screen into view inside its list, once, when the list first shows.
 * @param scrolls Whether the list scrolls on its own.
 * @returns The ref for the list.
 */
const useCurrentInView = (scrolls: boolean) => {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!scrolls) return;
    list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [scrolls]);
  return list;
};

/**
 * A group's heading and links; on the rail the heading hides, each link gets a tooltip and a folded group shows every item.
 * A group that folds takes the room left in the sidebar while it is open, and its links scroll on their own under its heading.
 * @param props The group, the item on screen and whether the sidebar is a rail.
 * @returns The group's navigation.
 */
export const NavGroupList = ({ group, current, collapsed = false }: NavGroupListProps) => {
  const labelId = useId();
  const itemsId = useId();
  const headed = group.hideLabel !== true && !collapsed;
  const shut = headed && group.fold?.open === false;
  const scrolls = group.fold !== undefined && !shut;
  const list = useCurrentInView(scrolls);
  const items = <Items id={itemsId} group={group} current={current} collapsed={collapsed} />;
  return (
    <nav
      className={cn(
        'mt-3 flex flex-col gap-px',
        collapsed && 'items-center',
        scrolls ? 'min-h-0' : 'shrink-0',
      )}
      {...(group.hideLabel === true || collapsed
        ? { 'aria-label': group.label }
        : { 'aria-labelledby': labelId })}
    >
      {headed ? (
        <Heading id={labelId} label={group.label} fold={group.fold} itemsId={itemsId} />
      ) : null}
      {shut ? (
        <div id={itemsId} />
      ) : scrolls ? (
        <Scroller
          label={`${group.label} list`}
          fade
          viewportRef={list}
          className="flex min-h-0 flex-col"
          viewportClassName="min-h-0 flex-1"
        >
          {items}
        </Scroller>
      ) : (
        items
      )}
    </nav>
  );
};
