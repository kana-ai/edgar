import type { CSSProperties } from 'react';
import { cn } from '#ui/styling/index';

/** A grey bar in the shape of text that has not loaded yet. */
export const Skeleton = ({
  width,
  className,
  style,
}: {
  width: number;
  className?: string | undefined;
  style?: CSSProperties | undefined;
}) => (
  <span
    aria-hidden="true"
    className={cn('block h-2.5 shrink-0 rounded-[5px] bg-selected', className)}
    style={{ width, ...style }}
  />
);
