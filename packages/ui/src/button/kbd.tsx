import type { ReactNode } from 'react';
import { cn } from '#ui/styling/index';

/**
 * A key the reader can press, drawn as a quiet keycap, e.g. ⌘K.
 * @param props The key and extra classes.
 * @returns The keycap.
 */
export const Kbd = ({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string | undefined;
}) => (
  <kbd
    className={cn(
      'inline-flex h-5 min-w-5 items-center justify-center rounded-chip px-[5px] font-sans text-[11px] leading-none font-medium text-text shadow-[inset_0_0_0_0.5px_var(--color-faint)]',
      className,
    )}
  >
    {children}
  </kbd>
);
