import { type ReactNode, useId, useState } from 'react';

export type ShowMoreProps = {
  /** Whether the content runs past its first part; short content shows whole, with no button. */
  long: boolean;
  /** Draws the content: its first part while `open` is false, all of it once opened. */
  children: (open: boolean) => ReactNode;
};

/** Long text that opens clamped, with a Show more button under it that opens it in place and turns into Show less. */
export const ShowMore = ({ long, children }: ShowMoreProps) => {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!long) return children(true);
  return (
    <div className="flex flex-col items-start gap-1">
      <div id={id} className="w-full">
        {children(open)}
      </div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOpen(!open);
        }}
        className="cursor-pointer rounded-[4px] border-0 bg-transparent p-0 text-meta font-medium text-muted outline-none hover-fine:hover:text-ink hover-fine:hover:underline focus-visible:ring-2 focus-visible:ring-focus"
      >
        {open ? 'Show less' : 'Show more'}
      </button>
    </div>
  );
};
