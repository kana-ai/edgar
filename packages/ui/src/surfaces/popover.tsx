import { Popover as BasePopover } from '@base-ui/react/popover';
import type { ComponentPropsWithRef } from 'react';
import { cn, type Styled } from '#ui/styling/index';

/** A popover's panel: where it sits against its trigger, and its width in pixels. */
export type PopoverPopupProps = Styled<
  Omit<ComponentPropsWithRef<typeof BasePopover.Popup>, 'style'>
> & {
  align?: 'start' | 'center' | 'end' | undefined;
  side?: 'top' | 'bottom' | 'left' | 'right' | undefined;
  /** The panel's width; it never runs past the screen less 16px on each side. */
  width?: number | undefined;
};

/**
 * The floating panel of a popover, in a portal, with the menus' radius, shadow and motion.
 * @param props Where it sits, its width, its classes and its content.
 * @returns The positioned panel.
 */
const PopoverPopup = ({
  align = 'start',
  side = 'bottom',
  width = 264,
  className,
  ...props
}: PopoverPopupProps) => (
  <BasePopover.Portal>
    <BasePopover.Positioner
      align={align}
      side={side}
      sideOffset={6}
      collisionPadding={16}
      className="z-50 outline-none"
    >
      <BasePopover.Popup
        style={{ width: `${width}px` }}
        className={cn(
          'max-w-[calc(100vw-32px)] origin-(--transform-origin) rounded-card bg-panel p-3 shadow-pop outline-none',
          'transition-[opacity,scale] duration-150 ease-arrive motion-reduce:transition-none',
          'data-[ending-style]:scale-98 data-[ending-style]:opacity-0 data-[starting-style]:scale-98 data-[starting-style]:opacity-0',
          className,
        )}
        {...props}
      />
    </BasePopover.Positioner>
  </BasePopover.Portal>
);

/**
 * The popover's heading, which names the panel for screen readers.
 * @param props The words and their classes.
 * @returns The title.
 */
const PopoverTitle = ({
  className,
  ...props
}: Styled<ComponentPropsWithRef<typeof BasePopover.Title>>) => (
  <BasePopover.Title className={cn('m-0 text-body font-medium text-ink', className)} {...props} />
);

/** A panel that opens from a trigger and holds a small form, such as a filter's value. */
export const Popover = {
  Root: BasePopover.Root,
  Trigger: BasePopover.Trigger,
  Popup: PopoverPopup,
  Title: PopoverTitle,
  Close: BasePopover.Close,
};
