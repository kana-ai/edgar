import { ScrollArea } from '@base-ui/react/scroll-area';
import type { ReactNode, Ref } from 'react';
import { cn } from '#ui/styling/index';

export type ScrollerProps = {
  /** Names the scrolling box for screen readers, e.g. "Code" or "Projects". */
  label: string;
  /** Classes for the box, such as `min-h-0 flex-1` to fill a column and scroll inside it. */
  className?: string | undefined;
  /** Classes for the part that scrolls, such as a maximum height. */
  viewportClassName?: string | undefined;
  viewportRef?: Ref<HTMLDivElement> | undefined;
  /** Fades the top and bottom 16 px while there is more to scroll that way. */
  fade?: boolean | undefined;
  children: ReactNode;
};

const BAR =
  'absolute flex opacity-0 transition-opacity duration-150 data-hovering:opacity-100 data-scrolling:opacity-100';

const FADE =
  '[mask-image:linear-gradient(to_bottom,transparent_0,black_min(16px,var(--scroll-area-overflow-y-start,0px)),black_calc(100%_-_min(16px,var(--scroll-area-overflow-y-end,0px))),transparent_100%)]';

/**
 * The house scroller: only its content scrolls, down and sideways, with thin bars shown on hover or while scrolling.
 * The content is a tab stop only while it scrolls.
 * @param props The label, the classes of the box and of the part that scrolls, a ref to that part, whether the edges fade, and the content.
 * @returns The scroller.
 */
export const Scroller = ({
  label,
  className,
  viewportClassName,
  viewportRef,
  fade = false,
  children,
}: ScrollerProps) => (
  <ScrollArea.Root className={cn('relative', className)}>
    <ScrollArea.Viewport
      ref={viewportRef}
      aria-label={label}
      className={cn(
        'outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset',
        fade && FADE,
        viewportClassName,
      )}
    >
      <ScrollArea.Content>{children}</ScrollArea.Content>
    </ScrollArea.Viewport>
    <ScrollArea.Scrollbar
      orientation="vertical"
      className={cn(BAR, 'inset-y-0 end-0 w-1.5 py-0.5 pe-0.5')}
    >
      <ScrollArea.Thumb className="w-full rounded-full bg-muted/50" />
    </ScrollArea.Scrollbar>
    <ScrollArea.Scrollbar
      orientation="horizontal"
      className={cn(BAR, 'inset-x-0 bottom-0 h-1.5 px-0.5 pb-0.5')}
    >
      <ScrollArea.Thumb className="h-full rounded-full bg-muted/50" />
    </ScrollArea.Scrollbar>
  </ScrollArea.Root>
);
