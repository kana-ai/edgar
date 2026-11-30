import { type ReactNode, useEffect, useRef } from 'react';
import { cn } from '#ui/styling/index';
import { Scroller } from '#ui/surfaces/index';

export type CodeWellProps = {
  /** Names the code for screen readers, e.g. "Last lines of root-tests". */
  label: string;
  /** Opens scrolled to the last line, for the end of a log. */
  end?: boolean | undefined;
  /** Classes for the well, e.g. its text colour or a flat corner inside a figure. */
  className?: string | undefined;
  children: ReactNode;
};

/**
 * Code or a log in a grey well: lines never wrap and only the code scrolls, sideways for a long line and down past eighteen lines.
 * The code is a tab stop only while it scrolls.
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
    <Scroller
      label={label}
      viewportRef={viewport}
      viewportClassName="max-h-87"
      className={cn('overflow-hidden rounded-[10px] bg-well text-ink', className)}
    >
      <pre className="m-0 w-max min-w-full px-3.5 py-3 font-mono text-meta leading-[18px] whitespace-pre">
        {children}
      </pre>
    </Scroller>
  );
};
