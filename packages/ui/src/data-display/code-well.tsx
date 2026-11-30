import { ScrollArea } from '@base-ui/react/scroll-area';
import { type ReactNode, type Ref, useEffect, useRef } from 'react';
import { cn } from '#ui/styling/index';

export type CodeWellProps = {
  /** Names the code for screen readers, e.g. "Last lines of root-tests". */
  label: string;
  /** Opens scrolled to the last line, for the end of a log. */
  end?: boolean | undefined;
  /** Classes for the well, e.g. its text colour or a flat corner inside a figure. */
  className?: string | undefined;
  children: ReactNode;
};

/** The props of the house code scroller. */
type CodeScrollProps = {
  label: string;
  className?: string | undefined;
  viewportClassName?: string | undefined;
  viewportRef?: Ref<HTMLDivElement> | undefined;
  children: ReactNode;
};

const BAR =
  'absolute flex opacity-0 transition-opacity duration-150 data-hovering:opacity-100 data-scrolling:opacity-100';

/**
 * The house scroller for code: only the code scrolls, down and sideways, with thin bars shown on hover or while scrolling.
 * The code is a tab stop only while it scrolls.
 * @param props The label, the classes of the box and of its viewport, a ref to the viewport, and the code.
 * @returns The scroller.
 */
export const CodeScroll = ({
  label,
  className,
  viewportClassName,
  viewportRef,
  children,
}: CodeScrollProps) => (
  <ScrollArea.Root className={cn('relative', className)}>
    <ScrollArea.Viewport
      ref={viewportRef}
      aria-label={label}
      className={cn(
        'outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset',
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

/**
 * Code or a log in a grey well: lines never wrap and only the code scrolls, sideways for a long line and down past eighteen lines.
 * @param props The label, whether it opens at the end, the classes and the lines.
 * @returns The well.
 */
export const CodeWell = ({ label, end = false, className, children }: CodeWellProps) => {
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = viewport.current;
    if (end && box !== null) box.scrollTop = box.scrollHeight;
  }, [end]);
  return (
    <CodeScroll
      label={label}
      viewportRef={viewport}
      viewportClassName="max-h-87"
      className={cn('overflow-hidden rounded-[10px] bg-well text-ink', className)}
    >
      <pre className="m-0 w-max min-w-full px-3.5 py-3 font-mono text-meta leading-[18px] whitespace-pre">
        {children}
      </pre>
    </CodeScroll>
  );
};
