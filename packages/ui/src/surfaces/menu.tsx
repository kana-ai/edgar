import { Menu as BaseMenu } from '@base-ui/react/menu';
import type { ComponentPropsWithRef, ReactNode } from 'react';
import { Kbd } from '#ui/button/index';
import { Icon, type IconSvgElement, Tick02Icon } from '#ui/icon/index';
import { cn, type Styled } from '#ui/styling/index';

export type MenuPopupProps = Styled<ComponentPropsWithRef<typeof BaseMenu.Popup>> & {
  align?: 'start' | 'center' | 'end' | undefined;
  side?: 'top' | 'bottom' | 'left' | 'right' | undefined;
};

const MenuPopup = ({ align = 'start', side = 'bottom', className, ...props }: MenuPopupProps) => (
  <BaseMenu.Portal>
    <BaseMenu.Positioner align={align} side={side} sideOffset={4} className="z-50 outline-none">
      <BaseMenu.Popup
        className={cn(
          'w-75 max-w-[calc(100vw-32px)] origin-(--transform-origin) rounded-card bg-panel p-1 shadow-pop outline-none',
          'transition-[opacity,scale] duration-150 ease-arrive motion-reduce:transition-none',
          'data-[ending-style]:scale-98 data-[ending-style]:opacity-0 data-[starting-style]:scale-98 data-[starting-style]:opacity-0',
          className,
        )}
        {...props}
      />
    </BaseMenu.Positioner>
  </BaseMenu.Portal>
);

const Lead = ({ lead }: { lead: number | IconSvgElement }) =>
  typeof lead === 'number' ? (
    <span className="inline-flex size-5 items-center justify-center rounded-chip text-[11px] leading-none font-medium text-muted inset-ring inset-ring-line">
      {lead}
    </span>
  ) : (
    <span className="inline-flex size-5 items-center justify-center text-muted">
      <Icon icon={lead} size={16} />
    </span>
  );

export type MenuItemProps = Styled<
  Omit<ComponentPropsWithRef<typeof BaseMenu.Item>, 'children' | 'label'>
> & {
  /** A stage number tile or an icon. */
  lead?: number | IconSvgElement | undefined;
  title: string;
  description?: ReactNode | undefined;
  recommended?: boolean | undefined;
  /** The keys that do the same from anywhere, shown at the end, such as "⌘,". */
  keys?: string | undefined;
};

const MenuItem = ({
  lead,
  title,
  description,
  recommended = false,
  keys,
  className,
  ...props
}: MenuItemProps) => (
  <BaseMenu.Item
    label={title}
    className={cn(
      'grid cursor-default gap-x-2.5 rounded-lg px-2.5 py-2 outline-none select-none',
      keys === undefined
        ? 'grid-cols-[20px_minmax(0,1fr)]'
        : 'grid-cols-[20px_minmax(0,1fr)_auto] items-center',
      'data-[highlighted]:bg-hover data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
      className,
    )}
    {...props}
  >
    <span className="flex">{lead === undefined ? null : <Lead lead={lead} />}</span>
    <span className="min-w-0">
      <span className="flex items-center gap-2 text-body font-medium text-ink">
        <span className="truncate">{title}</span>
        {recommended ? (
          <span className="inline-flex h-4.5 shrink-0 items-center rounded-chip bg-run-soft px-1.5 text-[11px] font-medium text-run">
            Recommended
          </span>
        ) : null}
      </span>
      {description === undefined ? null : (
        <span className="block text-meta text-muted">{description}</span>
      )}
    </span>
    {keys === undefined ? null : (
      <span aria-hidden="true" className="flex">
        <Kbd className="text-muted">{keys}</Kbd>
      </span>
    )}
  </BaseMenu.Item>
);

export type MenuRadioItemProps = Styled<
  Omit<ComponentPropsWithRef<typeof BaseMenu.RadioItem>, 'children' | 'label'>
> & {
  /** An icon before the title. */
  lead?: IconSvgElement | undefined;
  title: string;
};

/**
 * One choice of a radio group, ticked at the end while it is the group's value; the menu stays open on a pick.
 * @param props The icon, the title and the item's value.
 * @returns The item.
 */
const MenuRadioItem = ({ lead, title, className, ...props }: MenuRadioItemProps) => (
  <BaseMenu.RadioItem
    label={title}
    className={cn(
      'grid cursor-default grid-cols-[20px_minmax(0,1fr)_16px] items-center gap-x-2.5 rounded-lg px-2.5 py-2 text-body font-medium text-ink outline-none select-none',
      'data-[highlighted]:bg-hover data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
      className,
    )}
    {...props}
  >
    <span className="flex">{lead === undefined ? null : <Lead lead={lead} />}</span>
    <span className="truncate">{title}</span>
    <BaseMenu.RadioItemIndicator className="inline-flex text-ink">
      <Icon icon={Tick02Icon} size={16} />
    </BaseMenu.RadioItemIndicator>
  </BaseMenu.RadioItem>
);

/** One icon-only choice of a radio group: its title is its name for screen readers and its tooltip. */
export type MenuIconRadioItemProps = Styled<
  Omit<ComponentPropsWithRef<typeof BaseMenu.RadioItem>, 'children' | 'label'>
> & {
  icon: IconSvgElement;
  title: string;
};

/**
 * One choice of a row of icons, such as System, Light and Dark; the chosen one is drawn pressed and the menu stays open on a pick.
 * @param props The icon, the title and the item's value.
 * @returns The item.
 */
const MenuIconRadioItem = ({ icon, title, className, ...props }: MenuIconRadioItemProps) => (
  <BaseMenu.RadioItem
    label={title}
    aria-label={title}
    title={title}
    closeOnClick={false}
    className={cn(
      'inline-flex size-6.5 cursor-default items-center justify-center rounded-[6px] text-muted outline-none select-none',
      'transition-colors duration-140 ease-arrive motion-reduce:transition-none',
      'data-[highlighted]:bg-hover data-[highlighted]:text-ink data-[checked]:bg-panel data-[checked]:text-ink data-[checked]:shadow-card',
      className,
    )}
    {...props}
  >
    <Icon icon={icon} size={16} />
  </BaseMenu.RadioItem>
);

/**
 * The name of a group of items, read as the group's label.
 * @param props The words and their classes.
 * @returns The label.
 */
const MenuLabel = ({
  className,
  ...props
}: Styled<ComponentPropsWithRef<typeof BaseMenu.GroupLabel>>) => (
  <BaseMenu.GroupLabel
    className={cn('px-2.5 pt-1.5 pb-1 text-meta font-medium text-muted select-none', className)}
    {...props}
  />
);

/**
 * A hairline between parts of the menu.
 * @param props Its classes.
 * @returns The rule.
 */
const MenuSeparator = ({
  className,
  ...props
}: Styled<ComponentPropsWithRef<typeof BaseMenu.Separator>>) => (
  <BaseMenu.Separator className={cn('mx-1 my-1 h-px bg-line', className)} {...props} />
);

export const Menu = {
  Root: BaseMenu.Root,
  Trigger: BaseMenu.Trigger,
  Popup: MenuPopup,
  Item: MenuItem,
  Group: BaseMenu.Group,
  Label: MenuLabel,
  RadioGroup: BaseMenu.RadioGroup,
  RadioItem: MenuRadioItem,
  IconRadioItem: MenuIconRadioItem,
  Separator: MenuSeparator,
};
